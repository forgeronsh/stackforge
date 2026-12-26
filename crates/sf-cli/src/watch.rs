//! Watching the files of a project, for `stackforge dev` and `stackforge serve --watch`.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{DebounceEventResult, Debouncer, RecommendedCache, new_debouncer};

use crate::failure::Failure;
use crate::types::TYPES_FILE;

/// The app's secrets in dev, read again when the file changes.
pub const ENV_FILE: &str = ".env.local";
/// The people of the project in dev, read again when the file changes.
pub const PEOPLE_FILE: &str = ".stackforge/people.json";
/// What is given to the settings and flags of the app: read at each request, so the app needs no
/// reload, but a name it does not declare is told.
pub const SETTINGS_FILE: &str = ".stackforge/settings.json";

/// What changed since the last look.
pub enum Look {
    /// Nothing yet.
    Quiet,
    /// These paths, absolute.
    Changed(Vec<PathBuf>),
    /// The watcher is gone.
    Over,
}

pub struct Watch {
    // Dropped with the watch: it stops watching.
    _debouncer: Debouncer<RecommendedWatcher, RecommendedCache>,
    events: Receiver<DebounceEventResult>,
}

impl Watch {
    pub fn new<'a>(roots: impl IntoIterator<Item = &'a Path>) -> Result<Self, Failure> {
        let (tx, events) = channel::<DebounceEventResult>();
        let mut debouncer = new_debouncer(Duration::from_millis(100), None, tx)
            .map_err(|e| Failure::bug(format!("cannot watch files: {e}")))?;
        for root in roots {
            debouncer
                .watch(root, RecursiveMode::Recursive)
                .map_err(|e| Failure::bug(format!("cannot watch {}: {e}", root.display())))?;
        }
        Ok(Self {
            _debouncer: debouncer,
            events,
        })
    }

    /// Waits up to `for_at_most` for a change.
    pub fn look(&self, for_at_most: Duration) -> Look {
        match self.events.recv_timeout(for_at_most) {
            Ok(Ok(events)) => {
                let mut paths: Vec<PathBuf> = events
                    .iter()
                    .filter(|e| !e.kind.is_access())
                    .flat_map(|e| e.paths.iter().cloned())
                    .collect();
                paths.sort();
                paths.dedup();
                Look::Changed(paths)
            }
            Ok(Err(_)) | Err(RecvTimeoutError::Timeout) => Look::Quiet,
            Err(RecvTimeoutError::Disconnected) => Look::Over,
        }
    }
}

/// The path to show for a changed file, or `None` for what the app is not made of.
pub fn relevant(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let text = relative.to_str()?.replace('\\', "/");
    if is_setting(&text) {
        return Some(text);
    }
    if text == TYPES_FILE {
        return None;
    }
    let first = relative.components().next()?.as_os_str().to_str()?;
    if first.starts_with('.') || first == "node_modules" || first == "dist" {
        return None;
    }
    // public/ goes in the bundle as it is: any file there counts (images, fonts...).
    if first == "public" {
        return Some(text);
    }
    let wanted = [
        ".ts", ".tsx", ".js", ".json", ".sql", ".css", ".html", ".py",
    ];
    wanted.iter().any(|ext| text.ends_with(ext)).then_some(text)
}

/// A file the runtime reads and the bundle does not hold: a change needs no build.
pub fn is_setting(path: &str) -> bool {
    [ENV_FILE, PEOPLE_FILE, SETTINGS_FILE].contains(&path)
}

#[cfg(test)]
mod tests {
    use super::{is_setting, relevant};
    use std::path::Path;

    #[test]
    fn watches_the_source_and_the_settings() {
        let root = Path::new("/p");
        let shown = |path: &str| relevant(root, Path::new(path));
        assert_eq!(
            shown("/p/modules/a/x.action.ts").as_deref(),
            Some("modules/a/x.action.ts")
        );
        assert_eq!(
            shown("/p/public/logo.png").as_deref(),
            Some("public/logo.png")
        );
        assert_eq!(shown("/p/.env.local").as_deref(), Some(".env.local"));
        assert_eq!(
            shown("/p/.stackforge/people.json").as_deref(),
            Some(".stackforge/people.json")
        );
        assert_eq!(shown("/p/.stackforge/dev/bundle/x.js"), None);
        assert_eq!(shown("/p/.git/index.json"), None);
        assert_eq!(shown("/p/node_modules/x/index.ts"), None);
        assert_eq!(shown("/p/README.md"), None);
        assert_eq!(shown("/other/x.ts"), None);
        assert!(is_setting(".env.local") && !is_setting("app.ts"));
    }
}
