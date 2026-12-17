//! Diagnostics rendered for the terminal, --json and SARIF.
//!
//! A [`Finding`] is what the CLI shows of a diagnostic: the C6 fields it prints, read from a
//! full `stackforge.diagnostics/1` diagnostic or from the shorter one worker/1 sends (code,
//! severity, message, location). [`render`] writes it the Rust way: the code, the place, the
//! source line with the span underlined, then the notes, the named fixes and the doc page.

use serde::{Deserialize, Serialize};

/// The doc page base of the codes, as in `packages/contracts/src/diagnostics/codes.ts`.
pub const DOCS_BASE: &str = "https://stackforge.dev/docs/errors/";

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    #[default]
    Error,
    Warning,
    Info,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Location {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_line: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_column: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Note {
    /// `note` explains, `help` says what to do.
    pub kind: String,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Fix {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

/// One finding, as the terminal and `--json` show it.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Finding {
    /// The Stackforge code, `SF` and four digits; none for another tool's finding.
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub severity: Severity,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<Location>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<Note>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fixes: Vec<Fix>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub docs_url: Option<String>,
}

impl Finding {
    /// A finding of one of our codes, with its doc page.
    #[must_use]
    pub fn new(code: &str, severity: Severity, message: impl Into<String>) -> Self {
        Self {
            code: Some(code.to_owned()),
            severity,
            message: message.into(),
            docs_url: Some(docs_url(code)),
            ..Self::default()
        }
    }

    #[must_use]
    pub fn error(code: &str, message: impl Into<String>) -> Self {
        Self::new(code, Severity::Error, message)
    }

    #[must_use]
    pub fn at(mut self, path: impl Into<String>, line: Option<u64>, column: Option<u64>) -> Self {
        self.location = Some(Location {
            path: path.into(),
            line,
            column,
            ..Location::default()
        });
        self
    }

    #[must_use]
    pub fn help(mut self, message: impl Into<String>) -> Self {
        self.notes.push(Note {
            kind: "help".to_owned(),
            message: message.into(),
        });
        self
    }

    #[must_use]
    pub fn note(mut self, message: impl Into<String>) -> Self {
        self.notes.push(Note {
            kind: "note".to_owned(),
            message: message.into(),
        });
        self
    }

    #[must_use]
    pub fn fix(mut self, name: &str, summary: &str) -> Self {
        self.fixes.push(Fix {
            name: name.to_owned(),
            summary: Some(summary.to_owned()),
        });
        self
    }

    /// Reads a diagnostic in JSON: a full C6 one or the subset worker/1 sends. Unknown fields
    /// are ignored; `None` when even the message is missing.
    #[must_use]
    pub fn from_value(value: &serde_json::Value) -> Option<Self> {
        let mut finding: Self = serde_json::from_value(value.clone()).ok()?;
        if finding.docs_url.is_none() {
            finding.docs_url = finding.code.as_deref().map(docs_url);
        }
        Some(finding)
    }

    /// The finding of a full C6 diagnostic.
    #[must_use]
    pub fn from_contract(diagnostic: &sf_contract::diagnostics::Diagnostic) -> Option<Self> {
        serde_json::to_value(diagnostic)
            .ok()
            .as_ref()
            .and_then(Self::from_value)
    }

    #[must_use]
    pub fn is_error(&self) -> bool {
        self.severity == Severity::Error
    }
}

/// The doc page of a code.
#[must_use]
pub fn docs_url(code: &str) -> String {
    format!("{DOCS_BASE}{}", code.to_lowercase())
}

/// ANSI styles, written only when color is on.
struct Paint(bool);

impl Paint {
    fn wrap(&self, code: &str, text: &str) -> String {
        if self.0 {
            format!("\x1b[{code}m{text}\x1b[0m")
        } else {
            text.to_owned()
        }
    }
    fn red(&self, t: &str) -> String {
        self.wrap("31", t)
    }
    fn yellow(&self, t: &str) -> String {
        self.wrap("33", t)
    }
    fn cyan(&self, t: &str) -> String {
        self.wrap("36", t)
    }
    fn dim(&self, t: &str) -> String {
        self.wrap("90", t)
    }
    fn bold(&self, t: &str) -> String {
        self.wrap("1", t)
    }
    fn orange(&self, t: &str) -> String {
        // The brand orange: bright yellow on a 16-color terminal, as the CLI page says.
        self.wrap("38;5;208", t)
    }
}

/// Renders a finding for a terminal. `source` is the text of the file at its location, when
/// the caller could read it: the line is then shown with the span underlined.
#[must_use]
pub fn render(finding: &Finding, source: Option<&str>, color: bool) -> String {
    let p = Paint(color);
    let mut out = String::new();
    let (mark, code) = match finding.severity {
        Severity::Error => (p.red("✗"), finding.code.as_deref().map(|c| p.red(c))),
        Severity::Warning => (p.yellow("▲"), finding.code.as_deref().map(|c| p.yellow(c))),
        Severity::Info => (p.cyan("i"), finding.code.as_deref().map(|c| p.cyan(c))),
    };
    out.push_str(&format!("  {mark} "));
    if let Some(code) = code {
        out.push_str(&code);
        out.push(' ');
    }
    out.push_str(&p.bold(&finding.message));
    out.push('\n');

    if let Some(location) = &finding.location {
        let place = match (location.line, location.column) {
            (Some(l), Some(c)) => format!("{}:{l}:{c}", location.path),
            (Some(l), None) => format!("{}:{l}", location.path),
            _ => location.path.clone(),
        };
        out.push_str(&format!("    {} {place}\n", p.dim("-->")));
        if let (Some(line), Some(text)) = (location.line, source) {
            out.push_str(&snippet(&p, text, location, line));
        }
    }
    for note in &finding.notes {
        out.push_str(&format!(
            "    {} {}\n",
            p.dim(&format!("= {}:", note.kind)),
            note.message
        ));
    }
    if let (Some(code), Some(first)) = (&finding.code, finding.fixes.first()) {
        let summary = first.summary.as_deref().unwrap_or_default();
        out.push_str(&format!(
            "    {} {}  {}\n",
            p.dim("Fix:"),
            p.orange(&format!("stackforge fix {code} --apply {}", first.name)),
            p.dim(summary)
        ));
    }
    if let Some(url) = &finding.docs_url {
        out.push_str(&format!("    {} {}\n", p.dim("Docs:"), p.cyan(url)));
    }
    out
}

fn snippet(p: &Paint, text: &str, location: &Location, line: u64) -> String {
    let Some(content) = usize::try_from(line)
        .ok()
        .and_then(|l| l.checked_sub(1))
        .and_then(|i| text.lines().nth(i))
    else {
        return String::new();
    };
    let number = line.to_string();
    let gutter = " ".repeat(number.len());
    let mut out = format!("    {gutter} {}\n", p.dim("|"));
    out.push_str(&format!(
        "    {} {} {content}\n",
        p.dim(&number),
        p.dim("|")
    ));
    if let Some(column) = location.column {
        let start = usize::try_from(column.saturating_sub(1)).unwrap_or(0);
        let width = match (location.end_line, location.end_column) {
            (Some(end_line), Some(end)) if end_line == line && end > column => {
                usize::try_from(end - column).unwrap_or(1)
            }
            _ => content
                .chars()
                .skip(start)
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .count()
                .max(1),
        };
        out.push_str(&format!(
            "    {gutter} {} {}{}\n",
            p.dim("|"),
            " ".repeat(start),
            p.red(&"^".repeat(width))
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{Finding, Severity, render};

    #[test]
    fn reads_the_worker_subset() {
        let value = serde_json::json!({
            "code": "SF3001", "severity": "error", "message": "boom",
            "location": { "path": "app.ts", "line": 2, "column": 7 }, "extra": true
        });
        let finding = Finding::from_value(&value).unwrap();
        assert_eq!(finding.code.as_deref(), Some("SF3001"));
        assert_eq!(finding.severity, Severity::Error);
        assert_eq!(
            finding.docs_url.as_deref(),
            Some("https://stackforge.dev/docs/errors/sf3001")
        );
    }

    #[test]
    fn reads_every_valid_c6_fixture() {
        let dir = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/diagnostics/valid"
        );
        let mut seen = 0;
        for entry in std::fs::read_dir(dir).unwrap() {
            let text = std::fs::read_to_string(entry.unwrap().path()).unwrap();
            let report: serde_json::Value = serde_json::from_str(&text).unwrap();
            for d in report["diagnostics"].as_array().unwrap() {
                assert!(Finding::from_value(d).is_some(), "{d}");
                seen += 1;
            }
        }
        assert!(seen > 0);
    }

    #[test]
    fn renders_the_rust_way() {
        let finding = Finding::error("SF0004", "The project name is not valid")
            .at("app.ts", Some(2), Some(14))
            .help("use lowercase letters")
            .fix("rename", "rename the folder");
        let text = render(
            &finding,
            Some("line one\nexport const sayHello = 1;\n"),
            false,
        );
        assert_eq!(
            text,
            "  ✗ SF0004 The project name is not valid\n\
             \x20   --> app.ts:2:14\n\
             \x20     |\n\
             \x20   2 | export const sayHello = 1;\n\
             \x20     |              ^^^^^^^^\n\
             \x20   = help: use lowercase letters\n\
             \x20   Fix: stackforge fix SF0004 --apply rename  rename the folder\n\
             \x20   Docs: https://stackforge.dev/docs/errors/sf0004\n"
        );
    }
}
