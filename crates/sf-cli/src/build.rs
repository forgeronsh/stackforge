//! `stackforge build`: a `.sfb` Bundle, not sealed. The phases of the CLI page, in the same
//! order, those whose producer exists in phase 1: Config, Analyze (Static Analyser, no
//! execution), Schemas (Zod run in the worker), Worker (bundling), Bundle (written, packed and
//! read back against bundle.json).

use std::path::{Path, PathBuf};

use serde_json::json;
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_term::Term;
use sf_worker::Mode;

use crate::cli::BuildArgs;
use crate::codes;
use crate::failure::Failure;
use crate::pipeline::{self, Worker, source_of};
use crate::project::Project;
use crate::types;

pub fn run(term: &Term, args: &BuildArgs) -> Result<Exit, Failure> {
    let start = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let project = Project::find(&start)?;
    term.header(
        "build",
        &format!("{} {}", project.id, project.version),
        json!({ "app": project.id, "version": project.version }),
    );
    let out = args.out.clone().unwrap_or_else(|| default_out(&project));
    let packed = match make(term, &project, &out, !args.no_sourcemap)? {
        Made::Bundle(packed) => packed,
        Made::Refused(exit) => return Ok(exit),
    };

    let p = term.paint();
    let shown = out
        .strip_prefix(&project.root)
        .unwrap_or(&out)
        .display()
        .to_string();
    term.line("");
    term.line(&format!(
        "  {} Not sealed. It installs only as {}, where an owner allows it.",
        p.yellow("▲"),
        p.red("Unverified")
    ));
    term.line(&format!(
        "  {} in {}  {}",
        p.green("Bundle ready"),
        p.bold(&sf_core::time::human(term.elapsed())),
        p.dim(&format!("→ {shown}"))
    ));
    term.next("stackforge dev", "runs it in the Local Runtime");
    Ok(term.end(
        Exit::Done,
        json!({
            "bundle": out.display().to_string(),
            "digest": packed.digest,
            "files": packed.files,
            "bytes": packed.bytes,
            "sealed": false,
        }),
    ))
}

/// Where a build goes when the command does not say.
pub fn default_out(project: &Project) -> PathBuf {
    project.state_dir().join("dist").join(format!(
        "{}-{}.sfb",
        project.short_name(),
        project.version
    ))
}

/// What came of a build.
pub enum Made {
    Bundle(sf_bundle::Packed),
    /// The project has errors, shown and counted: the command ends there.
    Refused(Exit),
}

/// Builds the project into `out`, a line per phase.
pub fn make(term: &Term, project: &Project, out: &Path, sourcemap: bool) -> Result<Made, Failure> {
    let step = term.step("Config", "reading");
    let bun = match crate::runtime::bun() {
        Ok(bun) => bun,
        Err(failure) => {
            term.fail(step, "Bun not found");
            return Err(failure);
        }
    };
    term.ok(step, "app.ts, package.json");

    let step = term.step("Analyze", "Static Analyser, no execution");
    let mut analysis = pipeline::analyze(&project.root)?;
    // package.json's version, unless the command gave the project another.
    if let Some(version) = analysis.skeleton.pointer_mut("/manifest/app/version") {
        *version = json!(project.version);
    }
    show(term, &project.root, &analysis.findings);
    if analysis.has_errors() {
        term.fail(step, &refused(&analysis.findings));
        return Ok(Made::Refused(summary_fail(term, &analysis.findings)));
    }
    term.ok(step, &analysis.summary());
    types::write(&project.root, &analysis.skeleton);

    let step = term.step("Schemas", "running Zod in the worker");
    let mut worker = match Worker::start(project, &bun, Mode::Build) {
        Ok(w) => w,
        Err(failure) => {
            term.fail(step, "the build worker did not start");
            return Err(failure);
        }
    };
    let loaded = match worker.load(&analysis, &mut |_| {}) {
        Ok(loaded) => loaded,
        Err(failure) => {
            term.fail(step, "the app did not load");
            return Err(failure);
        }
    };
    show(term, &project.root, &loaded.findings);
    if loaded.findings.iter().any(Finding::is_error) {
        term.fail(step, &refused(&loaded.findings));
        worker.shutdown();
        return Ok(Made::Refused(summary_fail(term, &loaded.findings)));
    }
    term.ok(
        step,
        &format!(
            "{} schemas, {} definitions",
            loaded.schemas, loaded.definitions
        ),
    );

    let step = term.step("Worker", "bundling");
    let work_dir = project.state_dir().join("build");
    let bundled = match worker.bundle(&work_dir, true, sourcemap, &mut |_| {}) {
        Ok(b) => b,
        Err(failure) => {
            term.fail(step, "bundling failed");
            return Err(failure);
        }
    };
    worker.shutdown();
    let files = sf_bundle::read_dir(&bundled.dir).map_err(|e| bundle_failure(&bundled.dir, &e))?;
    let size: usize = files
        .iter()
        .filter(|(p, _)| p.starts_with("worker/"))
        .map(|(_, b)| b.len())
        .sum();
    term.ok(step, &format!("worker/ {}", kilobytes(size)));

    let step = term.step("Bundle", "writing .sfb");
    let packed = match pack_and_check(&files, out, &bundled.digest) {
        Ok(packed) => packed,
        Err(failure) => {
            term.fail(step, "the bundle does not verify");
            return Err(failure);
        }
    };
    let short = short_digest(&packed.digest);
    term.ok(step, &format!("{} files · {short}", packed.files));
    Ok(Made::Bundle(packed))
}

/// Verifies the folder, packs it, reads the archive back and verifies it again: a .sfb is only
/// announced once it matches its bundle.json and the digest the worker reported.
pub fn pack_and_check(
    files: &sf_bundle::Files,
    out: &Path,
    worker_digest: &str,
) -> Result<sf_bundle::Packed, Failure> {
    let index = sf_bundle::index(files).map_err(|e| bundle_failure(out, &e))?;
    let problems = sf_bundle::verify(&index, files);
    if !problems.is_empty() {
        return Err(mismatch(out, &problems));
    }
    let packed = sf_bundle::pack(files, out).map_err(|e| bundle_failure(out, &e))?;
    let back = sf_bundle::read_sfb(out).map_err(|e| bundle_failure(out, &e))?;
    let index_back = sf_bundle::index(&back).map_err(|e| bundle_failure(out, &e))?;
    let problems = sf_bundle::verify(&index_back, &back);
    if !problems.is_empty() || back != *files {
        return Err(mismatch(out, &problems));
    }
    if !worker_digest.is_empty() && worker_digest != packed.digest {
        return Err(Failure::new(
            Finding::error(
                codes::BUNDLE_MISMATCH,
                format!(
                    "The build worker reported {worker_digest}, the bundle hashes to {}",
                    packed.digest
                ),
            )
            .help("this is a bug in Stackforge's build: report it with the bundle"),
        ));
    }
    Ok(packed)
}

fn mismatch(out: &Path, problems: &[sf_bundle::Problem]) -> Failure {
    let mut finding = Finding::error(
        codes::BUNDLE_MISMATCH,
        "The written bundle does not match its bundle.json",
    )
    .at(out.display().to_string(), None, None);
    for problem in problems.iter().take(5) {
        finding = finding.note(problem.describe());
    }
    if problems.len() > 5 {
        finding = finding.note(format!("and {} more", problems.len() - 5));
    }
    Failure::new(finding)
}

fn bundle_failure(path: &Path, error: &sf_bundle::BundleError) -> Failure {
    Failure::new(
        Finding::error(
            codes::BUNDLE_MISMATCH,
            format!("The bundle cannot be used: {error}"),
        )
        .at(path.display().to_string(), None, None),
    )
}

/// Prints findings, each with its source line.
pub fn show(term: &Term, root: &Path, findings: &[Finding]) {
    for finding in findings {
        term.diagnostic(finding, source_of(root, finding).as_deref());
    }
}

fn refused(findings: &[Finding]) -> String {
    let errors = findings.iter().filter(|f| f.is_error()).count();
    format!("{errors} refused")
}

fn summary_fail(term: &Term, findings: &[Finding]) -> Exit {
    let p = term.paint();
    let errors = findings.iter().filter(|f| f.is_error()).count();
    let warnings = findings.len() - errors;
    term.line("");
    term.line(&format!(
        "  {} {} {warnings} warning{}",
        p.red(&format!("{errors} refused")),
        p.dim("·"),
        if warnings == 1 { "" } else { "s" }
    ));
    term.end(
        Exit::Failed,
        json!({ "errors": errors, "warnings": warnings }),
    )
}

fn kilobytes(bytes: usize) -> String {
    let kb = bytes.div_ceil(1000);
    format!("{kb} kB")
}

fn short_digest(digest: &str) -> String {
    let hex = digest.strip_prefix("sha256:").unwrap_or(digest);
    match (hex.get(..4), hex.get(hex.len().saturating_sub(4)..)) {
        (Some(a), Some(b)) => format!("sha256:{a}…{b}"),
        _ => digest.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::{pack_and_check, short_digest};
    use std::path::PathBuf;

    fn fixture(path: &str) -> sf_bundle::Files {
        let dir = PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/bundle"
        ));
        sf_bundle::read_dir(&dir.join(path)).unwrap()
    }

    #[test]
    fn packs_a_valid_fixture_and_checks_the_worker_digest() {
        let files = fixture("valid/notes");
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("notes-1.0.0.sfb");
        let digest = "sha256:6ef2c57ae18483d86306fb2a3cb4de9f701a210e93a33c51a47ca0b46573276a";
        let packed = pack_and_check(&files, &out, digest).unwrap();
        assert_eq!(packed.digest, digest);
        let wrong = pack_and_check(&files, &out, "sha256:00").unwrap_err();
        assert_eq!(wrong.finding.code.as_deref(), Some("SF2003"));
    }

    #[test]
    fn refuses_a_tampered_bundle() {
        let files = fixture("invalid-rules/tampered");
        let dir = tempfile::tempdir().unwrap();
        let failure = pack_and_check(&files, &dir.path().join("x.sfb"), "").unwrap_err();
        assert_eq!(failure.finding.code.as_deref(), Some("SF2003"));
        assert!(!dir.path().join("x.sfb").exists());
    }

    #[test]
    fn shortens_a_digest() {
        assert_eq!(short_digest("sha256:7f3a00000000c210"), "sha256:7f3a…c210");
    }
}
