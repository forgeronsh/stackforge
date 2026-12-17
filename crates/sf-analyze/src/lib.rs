//! The Static Analyser: reads an app's structure without running it (Oxc).
//!
//! It finds the SDK declarations of each file (`export const x = action({ literals }, code)`),
//! reads their literal options, follows imports, applies the framework rules (SF1xxx) and writes
//! two things the build needs (D4, hybrid):
//!
//! - the worker/1 skeleton the shell passes to the build worker's `load`, with a `manifest` field:
//!   the static part of `stackforge.manifest/4`, every default resolved, `schemas` left out (the
//!   worker fills it by running the Zod definitions, and the bridges' hashes with it);
//! - C6 diagnostics, never printed: the caller renders them.
//!
//! [`analyze`] reads the disk; [`analyze_sources`] does no I/O at all, for a watcher that holds
//! the files already and for a later WASM build (editor, review of bundles by Forgeron Cloud).

use std::path::{Path, PathBuf};

use sf_contract::diagnostics::{Diagnostic, Severity};
use sf_contract::worker_shell_message::ShellMessageVariant1Skeleton as Skeleton;

mod catalog;
pub mod codes;
mod diagnostic;
mod files;
mod parse;
mod project;
mod value;

pub use project::MANIFEST_FORMAT;

/// The analyzer's name in the skeleton.
pub const ANALYZER_NAME: &str = "sf-analyze";
/// The analyzer's version in the skeleton.
pub const ANALYZER_VERSION: &str = env!("CARGO_PKG_VERSION");

/// The permission catalog the checks of app.ts use: `(id, level, takes targets)`.
pub fn permission_catalog() -> &'static [(&'static str, &'static str, bool)] {
    catalog::PERMISSIONS
}

/// A file of the project: its path relative to the root, with `/`, and its text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceFile {
    pub path: String,
    pub text: String,
}

/// What the Static Analyser read.
#[derive(Clone, Debug)]
pub struct Analysis {
    /// The skeleton of worker/1, `manifest` included.
    pub skeleton: Skeleton,
    /// The static part of the manifest (`schemas` empty), the same as `skeleton.manifest`.
    pub manifest: serde_json::Value,
    pub diagnostics: Vec<Diagnostic>,
    /// How many source files were read.
    pub files_checked: usize,
}

impl Analysis {
    /// True when a diagnostic is an error: the build stops.
    pub fn has_errors(&self) -> bool {
        self.diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error)
    }
}

/// Only I/O fails; whatever is wrong in the app comes back as diagnostics.
#[derive(Debug, thiserror::Error)]
pub enum AnalyzeError {
    #[error("{0} is not a folder")]
    NotADirectory(PathBuf),
    #[error("cannot read {path}: {source}")]
    Read {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    /// The skeleton does not fit the worker/1 types: a bug of this crate.
    #[error("the skeleton does not match worker/1: {0}")]
    Skeleton(#[from] serde_json::Error),
}

/// Reads the project at `project_root`: app.ts, package.json, modules/, bridges/ and shared/.
pub fn analyze(project_root: &Path) -> Result<Analysis, AnalyzeError> {
    let files = files::read_project(project_root)?;
    analyze_sources(&files)
}

/// Reads the given files, with no I/O.
pub fn analyze_sources(files: &[SourceFile]) -> Result<Analysis, AnalyzeError> {
    let out = project::analyze(files);
    let texts = files
        .iter()
        .map(|f| (f.path.as_str(), f.text.as_str()))
        .collect();
    let diagnostics = diagnostic::render(out.findings, &texts);
    let files_checked = out
        .skeleton
        .get("files")
        .and_then(serde_json::Value::as_array)
        .map_or(0, Vec::len);
    let skeleton: Skeleton = serde_json::from_value(out.skeleton)?;
    Ok(Analysis {
        skeleton,
        manifest: out.manifest,
        diagnostics,
        files_checked,
    })
}
