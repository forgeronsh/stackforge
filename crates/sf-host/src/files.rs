//! The limits an app declares for its files (`resources.blob` of the manifest): the largest file
//! and the accepted media types. The same rules as host-core's `files.ts`, so that the Local
//! Runtime refuses what Forgeron Cloud refuses.

use std::sync::Arc;

use sf_core::host::{ErrorKind, HostError};

/// The size and the types of files the app accepts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileLimits {
    pub max_bytes: u64,
    /// Lowercase: `application/pdf`, `image/*`, `*/*`.
    pub types: Vec<String>,
}

impl FileLimits {
    /// `maxSize` like `25MB` (binary units) and the accepted types, or `None` when the size
    /// cannot be read.
    #[must_use]
    pub fn parse(max_size: &str, types: &[String]) -> Option<Self> {
        Some(Self {
            max_bytes: parse_size(max_size)?,
            types: types.iter().map(|t| t.to_lowercase()).collect(),
        })
    }

    /// Refuses a file over the size, or of a type the app did not declare.
    ///
    /// # Errors
    /// `too_large` or `constraint_failed`.
    pub fn check(&self, size: u64, content_type: Option<&str>) -> Result<(), HostError> {
        if size > self.max_bytes {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "This file is {size} bytes: the app accepts at most {} bytes.",
                    self.max_bytes
                ),
            ));
        }
        if !self.accepts(content_type) {
            return Err(HostError::new(
                ErrorKind::ConstraintFailed,
                format!(
                    "The file type `{}` is not accepted by this app.",
                    content_type.unwrap_or("application/octet-stream")
                ),
            ));
        }
        Ok(())
    }

    fn accepts(&self, content_type: Option<&str>) -> bool {
        let raw = content_type.unwrap_or("application/octet-stream");
        let media = raw
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        if media.is_empty() {
            return false;
        }
        self.types.iter().any(|accepted| {
            if accepted == "*" || accepted == "*/*" {
                return true;
            }
            accepted
                .strip_suffix('*')
                .filter(|stem| stem.ends_with('/'))
                .map_or(*accepted == media, |stem| media.starts_with(stem))
        })
    }
}

/// The type of a file by its name, for those met most.
#[must_use]
pub fn type_of(filename: &str) -> &'static str {
    let extension = filename.rsplit('.').next().unwrap_or_default();
    match extension.to_ascii_lowercase().as_str() {
        "csv" => "text/csv",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "jsonl" => "application/x-ndjson",
        "gif" => "image/gif",
        "jpg" | "jpeg" => "image/jpeg",
        "json" => "application/json",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "parquet" => "application/vnd.apache.parquet",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "txt" => "text/plain",
        "webp" => "image/webp",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// The bytes a base64 text decodes to, without decoding it.
pub(crate) fn decoded_len(base64: &str) -> u64 {
    let padding = base64.bytes().rev().take_while(|b| *b == b'=').count();
    (base64.len() / 4 * 3).saturating_sub(padding) as u64
}

fn parse_size(size: &str) -> Option<u64> {
    let digits = size.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let unit = size.strip_prefix(digits)?;
    if digits.starts_with('0') {
        return None;
    }
    let factor: u64 = match unit {
        "KB" => 1024,
        "MB" => 1024 * 1024,
        "GB" => 1024 * 1024 * 1024,
        _ => return None,
    };
    digits.parse::<u64>().ok()?.checked_mul(factor)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits() -> FileLimits {
        FileLimits::parse(
            "10KB",
            &["image/*".to_owned(), "Application/PDF".to_owned()],
        )
        .unwrap()
    }

    #[test]
    fn counts_decoded_bytes() {
        assert_eq!(decoded_len("SGk="), 2);
        assert_eq!(decoded_len("SGVs"), 3);
        assert_eq!(decoded_len(""), 0);
    }

    #[test]
    fn reads_sizes() {
        assert_eq!(parse_size("25MB"), Some(25 * 1024 * 1024));
        assert_eq!(parse_size("2GB"), Some(2 * 1024 * 1024 * 1024));
        for bad in ["0MB", "25", "25mb", "1.5MB", "", "MB"] {
            assert_eq!(parse_size(bad), None, "{bad}");
        }
    }

    #[test]
    fn refuses_a_big_file_and_a_foreign_type() {
        let l = limits();
        assert!(l.check(10 * 1024, Some("application/pdf")).is_ok());
        assert_eq!(
            l.check(10 * 1024 + 1, Some("application/pdf"))
                .unwrap_err()
                .kind,
            ErrorKind::TooLarge
        );
        assert_eq!(
            l.check(1, Some("text/plain")).unwrap_err().kind,
            ErrorKind::ConstraintFailed
        );
        assert!(l.check(1, Some("IMAGE/PNG; charset=binary")).is_ok());
        assert!(l.check(1, None).is_err());
    }
}

/// What an address from `blob.url` or `blob.upload` lets its holder do, until `exp` (epoch seconds).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct FileGrant {
    /// The resource name and the key of the file.
    pub r: String,
    pub k: String,
    /// `GET`, `PUT`, or `UPLOAD`: the parts of one upload.
    pub m: String,
    pub exp: i64,
    /// For a PUT: the media type the upload must declare.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub t: Option<String>,
    /// For a GET: the name the file is saved under.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub n: Option<String>,
    /// For an UPLOAD: its id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub u: Option<String>,
}

/// The signer of the addresses `blob.url` hands out: `<origin>/_sf/files/<token>`. The Local
/// Runtime's front checks the token and serves the file; the app never sees the bytes.
#[derive(Clone)]
pub struct FileUrls {
    /// Asked at each address: an app may move to a domain of its own while it runs.
    origin: Arc<dyn Fn() -> String + Send + Sync>,
    key: Vec<u8>,
}

/// Where the front answers the addresses.
pub const FILE_URL_PATH: &str = "/_sf/files/";

impl std::fmt::Debug for FileUrls {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FileUrls")
            .field("origin", &(self.origin)())
            .finish_non_exhaustive()
    }
}

impl FileUrls {
    /// Addresses on `origin` (`http://tasks.localhost:3000`), signed with `key`.
    #[must_use]
    pub fn new(origin: impl Into<String>, key: Vec<u8>) -> Self {
        let origin = origin.into();
        Self {
            origin: Arc::new(move || origin.clone()),
            key,
        }
    }

    /// Addresses on what `origin` says, signed with a key made now and known to this host alone.
    ///
    /// # Errors
    /// When the system has no randomness.
    pub fn random(origin: Arc<dyn Fn() -> String + Send + Sync>) -> Result<Self, getrandom::Error> {
        let mut key = vec![0_u8; 32];
        getrandom::fill(&mut key)?;
        Ok(Self { origin, key })
    }

    fn mac(&self, body: &str) -> Option<Vec<u8>> {
        use hmac::{Hmac, KeyInit as _, Mac as _};
        let mut mac = <Hmac<sha2::Sha256>>::new_from_slice(&self.key).ok()?;
        mac.update(body.as_bytes());
        Some(mac.finalize().into_bytes().to_vec())
    }

    /// The address for `grant`.
    #[must_use]
    pub fn sign(&self, grant: &FileGrant) -> Option<String> {
        use base64::Engine as _;
        let engine = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let body = engine.encode(serde_json::to_vec(grant).ok()?);
        let mac = engine.encode(self.mac(&body)?);
        Some(format!("{}{FILE_URL_PATH}{body}.{mac}", (self.origin)()))
    }

    /// The grant of a token this host signed, if it has not expired at `now` (epoch seconds).
    #[must_use]
    pub fn open(&self, token: &str, now: i64) -> Option<FileGrant> {
        use base64::Engine as _;
        use hmac::{Hmac, KeyInit as _, Mac as _};
        let engine = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let (body, mac) = token.split_once('.')?;
        let mut check = <Hmac<sha2::Sha256>>::new_from_slice(&self.key).ok()?;
        check.update(body.as_bytes());
        check.verify_slice(&engine.decode(mac).ok()?).ok()?;
        let grant: FileGrant = serde_json::from_slice(&engine.decode(body).ok()?).ok()?;
        (grant.exp > now).then_some(grant)
    }
}

#[cfg(test)]
mod url_tests {
    use super::*;

    fn grant(exp: i64) -> FileGrant {
        FileGrant {
            r: "main".into(),
            k: "a.pdf".into(),
            m: "PUT".into(),
            exp,
            t: Some("application/pdf".into()),
            n: None,
            u: None,
        }
    }

    fn token(url: &str) -> &str {
        url.rsplit('/').next().unwrap_or_default()
    }

    #[test]
    fn a_signed_address_opens_until_it_expires() {
        let urls = FileUrls::new(
            "http://tasks.localhost:3000",
            b"secret-of-32-bytes-secret-of-32!".to_vec(),
        );
        let url = urls.sign(&grant(100)).unwrap();
        assert!(url.starts_with("http://tasks.localhost:3000/_sf/files/"));
        assert_eq!(urls.open(token(&url), 99), Some(grant(100)));
        assert_eq!(urls.open(token(&url), 100), None);
    }

    #[test]
    fn a_changed_or_foreign_token_does_not_open() {
        let urls = FileUrls::new("http://x", b"secret-of-32-bytes-secret-of-32!".to_vec());
        let other = FileUrls::new("http://x", b"another-secret-another-secret-12".to_vec());
        let url = urls.sign(&grant(100)).unwrap();
        assert_eq!(other.open(token(&url), 0), None);
        let (body, mac) = token(&url).split_once('.').unwrap();
        let altered = format!("{}x.{mac}", body);
        assert_eq!(urls.open(&altered, 0), None);
        assert_eq!(urls.open("nope", 0), None);
    }
}
