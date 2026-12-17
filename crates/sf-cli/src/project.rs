//! Finding a project and what it says about itself: its root, its app id, its version.

use std::path::{Path, PathBuf};

use serde_json::Value;
use sf_diagnostics::Finding;

use crate::codes;
use crate::failure::Failure;

/// The file that marks a project root, next to package.json.
pub const APP_FILE: &str = "app.ts";
/// Where Stackforge keeps what it writes in a project.
pub const STATE_DIR: &str = ".stackforge";

#[derive(Clone, Debug)]
pub struct Project {
    pub root: PathBuf,
    /// `<owner>.<name>`, read from app.ts.
    pub id: String,
    /// From package.json.
    pub version: String,
}

impl Project {
    /// The project that holds `start`: the first folder upwards with app.ts and package.json.
    pub fn find(start: &Path) -> Result<Self, Failure> {
        let start = std::fs::canonicalize(start).map_err(|e| Failure::io(start, &e))?;
        let root = start
            .ancestors()
            .find(|dir| dir.join(APP_FILE).is_file() && dir.join("package.json").is_file())
            .ok_or_else(|| {
                Failure::new(
                    Finding::error(
                        codes::NO_PROJECT,
                        format!("No Stackforge project in {} or above it", start.display()),
                    )
                    .note("a project is a folder with app.ts and package.json")
                    .help("start one with `stackforge create`, or pass --dir"),
                )
            })?;
        let app = std::fs::read_to_string(root.join(APP_FILE))
            .map_err(|e| Failure::io(&root.join(APP_FILE), &e))?;
        let id = app_id(&app).unwrap_or_else(|| "local.app".to_owned());
        let package = root.join("package.json");
        let text = std::fs::read_to_string(&package).map_err(|e| Failure::io(&package, &e))?;
        let version = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("version").and_then(Value::as_str).map(str::to_owned))
            .unwrap_or_else(|| "0.0.0".to_owned());
        Ok(Self {
            root: root.to_path_buf(),
            id,
            version,
        })
    }

    /// The part of the id after the owner: `crm` in `moreau.crm`.
    pub fn short_name(&self) -> &str {
        self.id.split_once('.').map_or(self.id.as_str(), |(_, n)| n)
    }

    pub fn state_dir(&self) -> PathBuf {
        self.root.join(STATE_DIR)
    }
}

/// The span of the `id: "…"` literal in app.ts: the first `id` key with a string value.
pub fn id_span(source: &str) -> Option<(usize, usize)> {
    let mut from = 0;
    while let Some(found) = source.get(from..)?.find("id") {
        let at = from + found;
        from = at + 2;
        let before = source.get(..at)?.chars().next_back();
        if before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '.') {
            continue;
        }
        let rest = source.get(at + 2..)?;
        let trimmed = rest.trim_start();
        let Some(after_colon) = trimmed.strip_prefix(':') else {
            continue;
        };
        let value = after_colon.trim_start();
        let quote = value.chars().next()?;
        if quote != '"' && quote != '\'' {
            continue;
        }
        let start = source.len() - value.len() + 1;
        let end = start + source.get(start..)?.find(quote)?;
        return Some((start, end));
    }
    None
}

/// The app id written in app.ts.
pub fn app_id(source: &str) -> Option<String> {
    id_span(source).and_then(|(s, e)| source.get(s..e).map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::{Project, app_id, id_span};

    #[test]
    fn reads_the_app_id_literal() {
        let source = "import { app } from \"@stackforge/sdk\";\n\nexport default app({\n  id: \"lea.hello\",\n  name: \"Hello\",\n});\n";
        assert_eq!(app_id(source).as_deref(), Some("lea.hello"));
        let (s, e) = id_span(source).unwrap();
        assert_eq!(&source[s..e], "lea.hello");
        assert_eq!(
            app_id("const uid: 'x'; app({ id: 'a.b' })").as_deref(),
            Some("a.b")
        );
    }

    #[test]
    fn finds_the_root_from_a_subfolder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("app.ts"), "app({ id: \"moreau.crm\" })").unwrap();
        std::fs::write(dir.path().join("package.json"), "{\"version\":\"2.4.0\"}").unwrap();
        std::fs::create_dir_all(dir.path().join("modules/deals")).unwrap();
        let project = Project::find(&dir.path().join("modules/deals")).unwrap();
        assert_eq!(project.id, "moreau.crm");
        assert_eq!(project.version, "2.4.0");
        assert_eq!(project.short_name(), "crm");
    }

    #[test]
    fn says_sf0001_outside_a_project() {
        let dir = tempfile::tempdir().unwrap();
        let failure = Project::find(dir.path()).unwrap_err();
        assert_eq!(failure.finding.code.as_deref(), Some("SF0001"));
    }
}
