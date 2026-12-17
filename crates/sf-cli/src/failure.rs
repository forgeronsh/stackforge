//! A command that stops: one diagnostic, an exit code.

use sf_core::exit::Exit;
use sf_diagnostics::Finding;

use crate::codes;

#[derive(Debug)]
pub struct Failure {
    pub finding: Box<Finding>,
    pub exit: Exit,
    /// The text of the file the finding points at, for the underlined line.
    pub source: Option<String>,
    /// Already said on screen (a cancelled question): no diagnostic to print.
    pub quiet: bool,
    /// Findings shown before this one (an app's diagnostics), each with its file's text.
    pub before: Vec<(Finding, Option<String>)>,
}

impl Failure {
    pub fn new(finding: Finding) -> Self {
        Self {
            finding: Box::new(finding),
            exit: Exit::Failed,
            source: None,
            quiet: false,
            before: Vec::new(),
        }
    }

    /// The person cancelled a question (Ctrl+C, Esc): the frame already says it.
    pub fn cancelled() -> Self {
        let mut failure = Self::new(Finding {
            message: "Cancelled".to_owned(),
            ..Finding::default()
        });
        failure.quiet = true;
        failure
    }

    pub fn usage(error: &clap::Error) -> Self {
        let text = error.to_string();
        let mut lines = text.lines().filter(|l| !l.trim().is_empty());
        let first = lines
            .next()
            .unwrap_or("wrong command line")
            .trim_start_matches("error: ")
            .to_owned();
        let mut finding = Finding::error(codes::USAGE, first);
        for line in lines {
            let line = line.trim();
            if let Some(tip) = line.strip_prefix("tip: ") {
                finding = finding.help(tip);
            } else if line.starts_with("Usage:") {
                finding = finding.note(line);
            }
        }
        finding = finding.help("all commands: stackforge --help");
        Self {
            finding: Box::new(finding),
            exit: Exit::Usage,
            source: None,
            quiet: false,
            before: Vec::new(),
        }
    }

    pub fn io(path: &std::path::Path, error: &std::io::Error) -> Self {
        Self::new(
            Finding::error(codes::IO, format!("Cannot read or write a file: {error}")).at(
                path.display().to_string(),
                None,
                None,
            ),
        )
    }

    pub fn bug(message: impl std::fmt::Display) -> Self {
        Self::new(
            Finding::error(codes::BUG, format!("Stackforge failed: {message}"))
                .help("this is a bug in Stackforge; run again with --verbose and report it"),
        )
    }
}

impl From<Finding> for Failure {
    fn from(finding: Finding) -> Self {
        Self::new(finding)
    }
}
