//! Writes, reads and verifies a bundle (C1, `stackforge.bundle/1`).
//!
//! A bundle is a folder in dev and a deterministic ZIP archive (`.sfb`) everywhere else.
//! [`verify`] is the port of `packages/contracts/src/bundle/verify.ts`: the same rules, the same
//! problem codes, so that the CLI refuses what the runtime and Forgeron Cloud refuse.
//! [`pack`] writes the archive the same way every time: entries sorted by path, every timestamp
//! from `build.sourceDateEpoch`, fixed permissions, so two packs of one folder are equal bytes.

pub mod canonical;

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde_json::Value;
use sha2::{Digest, Sha256};

pub use canonical::{CanonicalError, canonical_json};

/// The index, beside every listed file.
pub const BUNDLE_INDEX: &str = "bundle.json";
/// The signatures, beside every listed file, never listed.
pub const BUNDLE_SIGNATURE: &str = "signature.json";
/// The format this crate reads and writes.
pub const BUNDLE_FORMAT: &str = "stackforge.bundle/1";

/// Every file of a bundle by its path inside the bundle (`/`-separated).
pub type Files = BTreeMap<String, Vec<u8>>;

#[derive(Debug, thiserror::Error)]
pub enum BundleError {
    #[error("cannot read {path}: {source}")]
    Read {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("cannot write {path}: {source}")]
    Write {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("the archive is not a valid .sfb: {0}")]
    Archive(String),
    #[error("{path} is not allowed in a bundle (link, or a name outside the bundle)")]
    Forbidden { path: String },
    #[error("bundle.json is missing")]
    NoIndex,
    #[error("bundle.json is not valid JSON: {0}")]
    IndexJson(serde_json::Error),
    #[error("bundle.json has no usable {0}")]
    IndexField(&'static str),
    #[error(transparent)]
    Canonical(#[from] CanonicalError),
}

/// A rule of C1 that a bundle breaks, with the same code as the TypeScript side.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Problem {
    pub code: &'static str,
    pub path: String,
}

impl Problem {
    fn new(code: &'static str, path: &str) -> Self {
        Self {
            code,
            path: path.to_owned(),
        }
    }

    /// One sentence for a person.
    #[must_use]
    pub fn describe(&self) -> String {
        let what = match self.code {
            "files_not_sorted" => "is not in path order in bundle.json",
            "duplicate_file" => "is listed twice in bundle.json",
            "missing_manifest" => "is missing: an app bundle needs its manifest",
            "entry_not_listed" => "is the entry but is not listed in bundle.json",
            "entry_outside_folder" => "is the entry but is outside its folder",
            "bad_migration_name" => "is not named <14 digits>_<name>.sql",
            "missing_file" => "is listed in bundle.json but missing",
            "unlisted_file" => "is in the bundle but not listed in bundle.json",
            "size_mismatch" => "does not have the size bundle.json gives",
            "digest_mismatch" => "does not have the digest bundle.json gives",
            "bad_format" => "is not a stackforge.bundle/1 index",
            _ => "breaks a rule of the bundle format",
        };
        format!("{} {what}", self.path)
    }
}

/// `sha256:<hex>` of some bytes.
#[must_use]
pub fn sha256(bytes: &[u8]) -> String {
    let hash = Sha256::digest(bytes);
    let mut out = String::with_capacity(71);
    out.push_str("sha256:");
    for byte in hash {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// What gets signed: the digest of bundle.json in canonical form (RFC 8785).
///
/// # Errors
/// When the index holds a number JSON canonical form cannot write the same in every language.
pub fn digest(index: &Value) -> Result<String, CanonicalError> {
    Ok(sha256(canonical_json(index)?.as_bytes()))
}

/// Parses bundle.json out of a bundle's files.
///
/// # Errors
/// When bundle.json is missing or is not JSON.
pub fn index(files: &Files) -> Result<Value, BundleError> {
    let bytes = files.get(BUNDLE_INDEX).ok_or(BundleError::NoIndex)?;
    serde_json::from_slice(bytes).map_err(BundleError::IndexJson)
}

fn is_migration(path: &str) -> bool {
    let Some(name) = path.strip_prefix("migrations/") else {
        return false;
    };
    let Some(stem) = name.strip_suffix(".sql") else {
        return false;
    };
    let (digits, rest) = stem.split_at(stem.len().min(14));
    digits.len() == 14
        && digits.bytes().all(|b| b.is_ascii_digit())
        && rest.len() > 1
        && rest.starts_with('_')
        && rest
            .bytes()
            .skip(1)
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

struct Listed<'a> {
    path: &'a str,
    size: Option<u64>,
    digest: Option<&'a str>,
}

fn listed(index: &Value) -> Vec<Listed<'_>> {
    index
        .get("files")
        .and_then(Value::as_array)
        .map(|files| {
            files
                .iter()
                .map(|f| Listed {
                    path: f.get("path").and_then(Value::as_str).unwrap_or_default(),
                    size: f.get("size").and_then(Value::as_u64),
                    digest: f.get("digest").and_then(Value::as_str),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Rules of bundle.json alone, beyond its JSON Schema (`bundleIndexProblems`).
#[must_use]
pub fn index_problems(index: &Value) -> Vec<Problem> {
    let mut problems = Vec::new();
    if index.get("format").and_then(Value::as_str) != Some(BUNDLE_FORMAT) {
        problems.push(Problem::new("bad_format", BUNDLE_INDEX));
    }
    let files = listed(index);
    let mut seen = std::collections::BTreeSet::new();
    let mut previous = "";
    for file in &files {
        if seen.contains(file.path) {
            problems.push(Problem::new("duplicate_file", file.path));
        } else if file.path < previous {
            problems.push(Problem::new("files_not_sorted", file.path));
        }
        seen.insert(file.path);
        previous = file.path;
        if file.path.starts_with("migrations/") && !is_migration(file.path) {
            problems.push(Problem::new("bad_migration_name", file.path));
        }
    }
    let kind = index.get("kind").and_then(Value::as_str);
    if kind == Some("config") {
        let path = index
            .pointer("/config/path")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !path.starts_with("config/") {
            problems.push(Problem::new("entry_outside_folder", path));
        }
        if !seen.contains(path) {
            problems.push(Problem::new("entry_not_listed", path));
        }
    } else {
        if !seen.contains("manifest.json") {
            problems.push(Problem::new("missing_manifest", "manifest.json"));
        }
        let entry = index
            .pointer("/entry/worker")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !entry.starts_with("worker/") {
            problems.push(Problem::new("entry_outside_folder", entry));
        }
        if !seen.contains(entry) {
            problems.push(Problem::new("entry_not_listed", entry));
        }
    }
    problems
}

/// Every file against bundle.json (`bundleContentProblems`): each listed file present with its
/// size and digest, and nothing else but bundle.json and signature.json.
#[must_use]
pub fn verify(index: &Value, files: &Files) -> Vec<Problem> {
    let mut problems = index_problems(index);
    let entries = listed(index);
    let names: std::collections::BTreeSet<&str> = entries.iter().map(|f| f.path).collect();
    for file in &entries {
        let Some(bytes) = files.get(file.path) else {
            problems.push(Problem::new("missing_file", file.path));
            continue;
        };
        if Some(bytes.len() as u64) != file.size {
            problems.push(Problem::new("size_mismatch", file.path));
        }
        if Some(sha256(bytes).as_str()) != file.digest {
            problems.push(Problem::new("digest_mismatch", file.path));
        }
    }
    for path in files.keys() {
        if path == BUNDLE_INDEX || path == BUNDLE_SIGNATURE {
            continue;
        }
        if !names.contains(path.as_str()) {
            problems.push(Problem::new("unlisted_file", path));
        }
    }
    problems
}

/// Reads a bundle folder. Links are refused: a bundle holds only regular files.
///
/// # Errors
/// When a file cannot be read, or a link or a non UTF-8 name is found.
pub fn read_dir(root: &Path) -> Result<Files, BundleError> {
    let mut files = Files::new();
    walk(root, root, &mut files)?;
    Ok(files)
}

fn walk(root: &Path, dir: &Path, files: &mut Files) -> Result<(), BundleError> {
    let read = |source| BundleError::Read {
        path: dir.to_path_buf(),
        source,
    };
    for entry in fs::read_dir(dir).map_err(read)? {
        let entry = entry.map_err(read)?;
        let path = entry.path();
        let kind = entry.file_type().map_err(read)?;
        let relative = path
            .strip_prefix(root)
            .ok()
            .and_then(Path::to_str)
            .map(|s| s.replace('\\', "/"))
            .ok_or_else(|| BundleError::Forbidden {
                path: path.display().to_string(),
            })?;
        if kind.is_symlink() {
            return Err(BundleError::Forbidden { path: relative });
        }
        if kind.is_dir() {
            walk(root, &path, files)?;
        } else {
            let bytes = fs::read(&path).map_err(|source| BundleError::Read {
                path: path.clone(),
                source,
            })?;
            files.insert(relative, bytes);
        }
    }
    Ok(())
}

/// What [`pack`] wrote.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Packed {
    /// `sha256:` of bundle.json in canonical form: what a Seal would sign.
    pub digest: String,
    /// The number of files bundle.json lists.
    pub files: usize,
    /// The size of the archive.
    pub bytes: u64,
}

/// Packs a bundle's files into a deterministic `.sfb` archive at `out`. The caller verifies
/// first; this only writes.
///
/// # Errors
/// When bundle.json is missing or unusable, or the archive cannot be written.
pub fn pack(files: &Files, out: &Path) -> Result<Packed, BundleError> {
    let index = index(files)?;
    let epoch = index
        .pointer("/build/sourceDateEpoch")
        .and_then(Value::as_i64)
        .ok_or(BundleError::IndexField("build.sourceDateEpoch"))?;
    let time = dos_time(epoch).ok_or(BundleError::IndexField("build.sourceDateEpoch"))?;
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .last_modified_time(time)
        .unix_permissions(0o644);

    let write_err = |e: std::io::Error| BundleError::Write {
        path: out.to_path_buf(),
        source: e,
    };
    let zip_err = |e: zip::result::ZipError| BundleError::Write {
        path: out.to_path_buf(),
        source: std::io::Error::other(e.to_string()),
    };
    if let Some(parent) = out.parent() {
        fs::create_dir_all(parent).map_err(write_err)?;
    }
    let mut buffer = std::io::Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut buffer);
        // BTreeMap order: byte order of the paths, the same as bundle.json's sort for ASCII.
        for (path, bytes) in files {
            writer.start_file(path, options).map_err(zip_err)?;
            writer.write_all(bytes).map_err(write_err)?;
        }
        writer.finish().map_err(zip_err)?;
    }
    let archive = buffer.into_inner();
    fs::write(out, &archive).map_err(write_err)?;
    Ok(Packed {
        digest: digest(&index)?,
        files: listed(&index).len(),
        bytes: archive.len() as u64,
    })
}

/// Reads a `.sfb` archive back into files. Directories are skipped; links, absolute names,
/// `..` and duplicates are refused.
///
/// # Errors
/// When the archive cannot be read or holds a forbidden entry.
pub fn read_sfb(path: &Path) -> Result<Files, BundleError> {
    let bytes = fs::read(path).map_err(|source| BundleError::Read {
        path: path.to_path_buf(),
        source,
    })?;
    read_sfb_bytes(&bytes)
}

/// [`read_sfb`], for an archive already in memory.
///
/// # Errors
/// When the archive cannot be read or holds a forbidden entry.
pub fn read_sfb_bytes(archive: &[u8]) -> Result<Files, BundleError> {
    let archive_err = |e: zip::result::ZipError| BundleError::Archive(e.to_string());
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(archive)).map_err(archive_err)?;
    let mut files = Files::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(archive_err)?;
        let name = entry.name().map_err(archive_err)?.into_owned();
        if entry.is_dir() {
            continue;
        }
        let safe = !name.starts_with('/')
            && !name.contains('\\')
            && name
                .split('/')
                .all(|s| !s.is_empty() && s != "." && s != "..");
        if entry.is_symlink() || !safe || files.contains_key(&name) {
            return Err(BundleError::Forbidden { path: name });
        }
        let mut bytes = Vec::new();
        entry
            .read_to_end(&mut bytes)
            .map_err(|source| BundleError::Read {
                path: PathBuf::from(&name),
                source,
            })?;
        files.insert(name, bytes);
    }
    Ok(files)
}

/// A ZIP timestamp from seconds since 1970 (UTC). ZIP counts from 1980, as C1 requires.
fn dos_time(epoch: i64) -> Option<zip::DateTime> {
    let days = epoch.div_euclid(86_400);
    let secs = epoch.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    zip::DateTime::from_date_and_time(
        u16::try_from(year).ok()?,
        u8::try_from(month).ok()?,
        u8::try_from(day).ok()?,
        u8::try_from(secs / 3600).ok()?,
        u8::try_from(secs % 3600 / 60).ok()?,
        u8::try_from(secs % 60).ok()?,
    )
    .ok()
}

/// Howard Hinnant's days-to-civil: the proleptic Gregorian date of a day count since 1970.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::{civil_from_days, pack, read_dir, read_sfb, sha256, verify};
    use std::path::PathBuf;

    fn fixtures() -> PathBuf {
        PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/bundle"
        ))
    }

    #[test]
    fn hashes_like_web_crypto() {
        assert_eq!(
            sha256(b""),
            "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn dates_from_epoch() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(1_797_465_600 / 86_400), (2026, 12, 17));
    }

    #[test]
    fn every_valid_fixture_verifies() {
        for name in ["crm", "notes"] {
            let files = read_dir(&fixtures().join("valid").join(name)).unwrap();
            let index = super::index(&files).unwrap();
            assert_eq!(verify(&index, &files), vec![], "{name}");
        }
    }

    #[test]
    fn every_invalid_rule_fixture_is_refused_like_typescript() {
        let expected = [
            ("bad-migration-name", "bad_migration_name"),
            ("no-manifest", "missing_manifest"),
            ("tampered", "digest_mismatch"),
            ("unlisted-file", "unlisted_file"),
            ("unsorted-files", "files_not_sorted"),
        ];
        for (name, code) in expected {
            let files = read_dir(&fixtures().join("invalid-rules").join(name)).unwrap();
            let index = super::index(&files).unwrap();
            let codes: Vec<&str> = verify(&index, &files).iter().map(|p| p.code).collect();
            assert!(codes.contains(&code), "{name}: {codes:?}");
        }
    }

    #[test]
    fn packs_the_same_bytes_twice_and_reads_them_back() {
        let files = read_dir(&fixtures().join("valid/notes")).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let a = pack(&files, &dir.path().join("a.sfb")).unwrap();
        let b = pack(&files, &dir.path().join("b.sfb")).unwrap();
        assert_eq!(a, b);
        assert_eq!(
            std::fs::read(dir.path().join("a.sfb")).unwrap(),
            std::fs::read(dir.path().join("b.sfb")).unwrap()
        );
        let back = read_sfb(&dir.path().join("a.sfb")).unwrap();
        assert_eq!(back, files);
        assert_eq!(a.files, 4);
        assert!(a.digest.starts_with("sha256:"));
    }
}
