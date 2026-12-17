//! Findings, turned into C6 diagnostics (`stackforge.diagnostics/1`) with positions in Unicode
//! scalar values, lines and columns from 1, end exclusive.

use std::collections::HashMap;

use serde_json::{Value as Json, json};
use sf_contract::diagnostics::Diagnostic;

use crate::codes;
use crate::value::Range;

/// The provider of every diagnostic of this crate.
pub const PROVIDER: &str = "stackforge";

#[derive(Clone, Debug)]
pub struct Edit {
    pub path: String,
    pub range: Range,
    pub text: String,
}

#[derive(Clone, Debug)]
pub struct FixSpec {
    pub name: &'static str,
    pub safe: bool,
    pub summary: String,
    pub edits: Vec<Edit>,
}

#[derive(Clone, Debug)]
pub struct Finding {
    pub code: &'static str,
    pub path: Option<String>,
    pub range: Option<Range>,
    pub message: String,
    pub label: Option<String>,
    pub related: Vec<(String, Range, String)>,
    pub notes: Vec<(&'static str, String)>,
    pub fixes: Vec<FixSpec>,
}

impl Finding {
    pub fn new(code: &'static str, path: &str, range: Range, message: impl Into<String>) -> Self {
        Self {
            code,
            path: Some(path.to_owned()),
            range: Some(range),
            message: message.into(),
            label: None,
            related: Vec::new(),
            notes: Vec::new(),
            fixes: Vec::new(),
        }
    }

    /// A finding about a whole file (`line: null`), or about no file at all.
    pub fn whole(code: &'static str, path: Option<&str>, message: impl Into<String>) -> Self {
        Self {
            code,
            path: path.map(str::to_owned),
            range: None,
            message: message.into(),
            label: None,
            related: Vec::new(),
            notes: Vec::new(),
            fixes: Vec::new(),
        }
    }

    pub fn label(mut self, label: impl Into<String>) -> Self {
        self.label = Some(label.into());
        self
    }

    pub fn help(mut self, help: impl Into<String>) -> Self {
        self.notes.push(("help", help.into()));
        self
    }

    pub fn note(mut self, note: impl Into<String>) -> Self {
        self.notes.push(("note", note.into()));
        self
    }

    pub fn related(mut self, path: &str, range: Range, message: impl Into<String>) -> Self {
        self.related.push((path.to_owned(), range, message.into()));
        self
    }

    pub fn fix(mut self, fix: FixSpec) -> Self {
        self.fixes.push(fix);
        self
    }
}

/// Line starts of a file, to turn byte offsets into lines and columns.
pub struct LineIndex<'t> {
    text: &'t str,
    starts: Vec<usize>,
}

impl<'t> LineIndex<'t> {
    pub fn new(text: &'t str) -> Self {
        let mut starts = vec![0];
        starts.extend(text.match_indices('\n').map(|(i, _)| i + 1));
        Self { text, starts }
    }

    /// `(line, column)` of a byte offset, both from 1, the column in Unicode scalar values.
    pub fn position(&self, offset: u32) -> (u64, u64) {
        let offset = usize::try_from(offset)
            .unwrap_or(usize::MAX)
            .min(self.text.len());
        let line = self.starts.partition_point(|&s| s <= offset).max(1);
        let start = self.starts.get(line - 1).copied().unwrap_or(0);
        let column = self
            .text
            .get(start..offset)
            .map_or(0, |s| s.chars().count());
        (line as u64, column as u64 + 1)
    }

    pub fn lines(&self) -> usize {
        if self.text.ends_with('\n') {
            self.starts.len() - 1
        } else {
            self.starts.len()
        }
    }
}

fn location(path: &str, range: Option<Range>, index: Option<&LineIndex<'_>>) -> Json {
    match (range, index) {
        (Some(r), Some(ix)) => {
            let (line, column) = ix.position(r.start);
            let (end_line, end_column) = ix.position(r.end);
            json!({ "path": path, "line": line, "column": column, "end_line": end_line, "end_column": end_column })
        }
        _ => {
            json!({ "path": path, "line": null, "column": null, "end_line": null, "end_column": null })
        }
    }
}

/// Turns findings into C6 diagnostics, sorted by path, position and code.
pub fn render(findings: Vec<Finding>, texts: &HashMap<&str, &str>) -> Vec<Diagnostic> {
    let indexes: HashMap<&str, LineIndex<'_>> =
        texts.iter().map(|(p, t)| (*p, LineIndex::new(t))).collect();
    let mut out: Vec<(String, u32, &'static str, Diagnostic)> = Vec::new();
    for f in findings {
        let info = codes::info(f.code);
        let severity = info.map_or("error", |c| c.severity.as_str());
        let loc = f
            .path
            .as_deref()
            .map(|p| location(p, f.range, indexes.get(p)));
        let (line, column) = match (&f.path, f.range) {
            (Some(p), Some(r)) => indexes
                .get(p.as_str())
                .map_or((0, 0), |ix| ix.position(r.start)),
            _ => (0, 0),
        };
        let id = format!(
            "{PROVIDER}:{}:{}:{line}:{column}",
            f.code,
            f.path.as_deref().unwrap_or("-")
        );
        let related: Vec<Json> = f
            .related
            .iter()
            .map(|(p, r, m)| json!({ "location": location(p, Some(*r), indexes.get(p.as_str())), "message": m }))
            .collect();
        let notes: Vec<Json> = f
            .notes
            .iter()
            .map(|(k, m)| json!({ "kind": k, "message": m }))
            .collect();
        let fixes: Vec<Json> = f
            .fixes
            .iter()
            .filter(|fix| !fix.edits.is_empty())
            .map(|fix| {
                let edits: Vec<Json> = fix
                    .edits
                    .iter()
                    .map(|e| {
                        let ix = indexes.get(e.path.as_str());
                        let (line, column) = ix.map_or((1, 1), |ix| ix.position(e.range.start));
                        let (end_line, end_column) =
                            ix.map_or((1, 1), |ix| ix.position(e.range.end));
                        json!({ "path": e.path, "line": line, "column": column, "end_line": end_line, "end_column": end_column, "text": e.text })
                    })
                    .collect();
                json!({ "name": fix.name, "safe": fix.safe, "summary": fix.summary, "edits": edits })
            })
            .collect();
        let doc = json!({
            "id": id,
            "code": f.code,
            "rule": f.code,
            "provider": PROVIDER,
            "central_rule": null,
            "severity": severity,
            "message": f.message,
            "location": loc,
            "label": f.label,
            "related": related,
            "notes": notes,
            "fixes": fixes,
            "docs_url": codes::docs_url(f.code),
        });
        if let Ok(d) = serde_json::from_value::<Diagnostic>(doc) {
            let start = f.range.map_or(0, |r| r.start);
            out.push((f.path.unwrap_or_default(), start, f.code, d));
        }
    }
    out.sort_by(|a, b| (&a.0, a.1, a.2).cmp(&(&b.0, b.1, b.2)));
    out.into_iter().map(|(_, _, _, d)| d).collect()
}
