//! What build and dev share: read the app without running it (Static Analyser), then run its
//! definitions and write the Bundle in the build worker (worker/1).

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;
use sf_diagnostics::Finding;
use sf_worker::{Event, Mode, Process, Session, WorkerError};

use crate::codes;
use crate::failure::Failure;
use crate::project::{APP_FILE, Project};

/// What the Static Analyser read.
pub struct Analysis {
    /// The skeleton worker/1 `load` takes, with the static manifest under `manifest`.
    pub skeleton: Value,
    pub findings: Vec<Finding>,
}

impl Analysis {
    pub fn has_errors(&self) -> bool {
        self.findings.iter().any(Finding::is_error)
    }

    pub fn count(&self, kind: &str) -> usize {
        self.skeleton
            .get("definitions")
            .and_then(Value::as_array)
            .map_or(0, |d| {
                d.iter().filter(|x| text(x, "kind") == Some(kind)).count()
            })
    }

    pub fn modules(&self) -> usize {
        let mut modules: Vec<&str> = self
            .skeleton
            .get("definitions")
            .and_then(Value::as_array)
            .map(|d| d.iter().filter_map(|x| text(x, "module")).collect())
            .unwrap_or_default();
        modules.sort_unstable();
        modules.dedup();
        modules.len()
    }

    /// `3 modules, 14 actions, 2 queries`.
    pub fn summary(&self) -> String {
        let plural = |n: usize, word: &str| {
            if n == 1 {
                format!("1 {word}")
            } else if let Some(stem) = word.strip_suffix('y') {
                format!("{n} {stem}ies")
            } else {
                format!("{n} {word}s")
            }
        };
        let mut parts = vec![plural(self.modules(), "module")];
        for (kind, word) in [
            ("action", "action"),
            ("query", "query"),
            ("route", "route"),
            ("page", "page"),
        ] {
            let n = self.count(kind);
            if n > 0 {
                parts.push(plural(n, word));
            }
        }
        parts.join(", ")
    }
}

/// Reads the project with the Static Analyser. Its findings are not failures here: the caller
/// decides from their severities.
pub fn analyze(root: &Path) -> Result<Analysis, Failure> {
    let analysis = sf_analyze::analyze(root).map_err(|e| {
        Failure::new(Finding::error(
            codes::IO,
            format!("The Static Analyser cannot read the project: {e}"),
        ))
    })?;
    let mut skeleton = serde_json::to_value(&analysis.skeleton).map_err(Failure::bug)?;
    if let Some(map) = skeleton.as_object_mut() {
        map.entry("manifest").or_insert(analysis.manifest.clone());
    }
    let findings = analysis
        .diagnostics
        .iter()
        .filter_map(Finding::from_contract)
        .collect();
    Ok(Analysis { skeleton, findings })
}

/// What `load` gave.
pub struct Loaded {
    pub definitions: usize,
    pub schemas: usize,
    pub findings: Vec<Finding>,
}

/// What `bundle` wrote.
pub struct Bundled {
    pub dir: PathBuf,
    pub digest: String,
}

/// A build worker for one project.
pub struct Worker {
    root: PathBuf,
    session: Session<Process>,
    pub log: PathBuf,
}

impl Worker {
    /// Starts the worker on the project's Bun and says hello.
    pub fn start(project: &Project, bun: &Path, mode: Mode) -> Result<Self, Failure> {
        let entry = sf_worker::locate_entry(&project.root).ok_or_else(|| {
            Failure::new(
                Finding::error(
                    codes::NOT_INSTALLED,
                    "The project's dependencies are not installed",
                )
                .note("the build worker comes with @stackforge/build, in node_modules")
                .help(format!("run `bun install` in {}", project.root.display())),
            )
        })?;
        let log = project.state_dir().join("logs/worker.log");
        let process = Process::spawn(
            bun,
            &[entry.display().to_string()],
            &project.root,
            Some(&log),
        )
        .map_err(|e| worker_stopped(&log, &e.to_string()))?;
        let mut session = Session::new(process).with_timeout(Duration::from_secs(300));
        let root = project.root.display().to_string();
        session
            .hello(sf_core::version(), &root, mode)
            .map_err(|e| from_worker(&project.root, &log, e))?;
        Ok(Self {
            root: project.root.clone(),
            session,
            log,
        })
    }

    pub fn load(
        &mut self,
        analysis: &Analysis,
        on_event: &mut dyn FnMut(Event),
    ) -> Result<Loaded, Failure> {
        let mut findings = Vec::new();
        let result = self
            .session
            .load(APP_FILE, &analysis.skeleton, &mut |event| {
                if let Event::Diagnostic(value) = &event
                    && let Some(f) = Finding::from_value(value)
                {
                    findings.push(f);
                }
                on_event(event);
            })
            .map_err(|e| from_worker(&self.root, &self.log, e))?;
        let definitions = result
            .get("definitions")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        let schemas = result
            .get("definitions")
            .and_then(Value::as_array)
            .map_or(0, |defs| {
                defs.iter()
                    .filter_map(|d| d.get("schemas").and_then(Value::as_object))
                    .map(serde_json::Map::len)
                    .sum()
            });
        // The comparison of D4: what one side saw and the other did not, as diagnostics.
        for (side, code, why) in [
            (
                "only_static",
                codes::ONLY_STATIC,
                "read in the code but not found when the app ran",
            ),
            (
                "only_runtime",
                codes::ONLY_RUNTIME,
                "found when the app ran but not readable in the code",
            ),
        ] {
            let listed = result
                .pointer(&format!("/comparison/{side}"))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for d in listed {
                let name = format!(
                    "{} {}.{}",
                    text(&d, "kind").unwrap_or("definition"),
                    text(&d, "module").unwrap_or("?"),
                    text(&d, "name").unwrap_or("?")
                );
                if !findings
                    .iter()
                    .any(|f| f.code.as_deref() == Some(code) && f.message.contains(&name))
                {
                    findings.push(Finding::error(code, format!("The {name} is {why}")));
                }
            }
        }
        Ok(Loaded {
            definitions,
            schemas,
            findings,
        })
    }

    pub fn bundle(
        &mut self,
        out_dir: &Path,
        production: bool,
        sourcemap: bool,
        on_event: &mut dyn FnMut(Event),
    ) -> Result<Bundled, Failure> {
        let result = self
            .session
            .bundle(
                &out_dir.display().to_string(),
                production,
                sourcemap,
                on_event,
            )
            .map_err(|e| from_worker(&self.root, &self.log, e))?;
        let dir = result
            .get("bundle_dir")
            .and_then(Value::as_str)
            .map_or_else(|| out_dir.to_path_buf(), PathBuf::from);
        let dir = if dir.is_absolute() {
            dir
        } else {
            self.root.join(dir)
        };
        Ok(Bundled {
            dir,
            digest: result
                .get("digest")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
        })
    }

    pub fn invalidate(&mut self, paths: &[String]) -> Result<(), Failure> {
        self.session
            .invalidate(paths)
            .map_err(|e| from_worker(&self.root, &self.log, e))
    }

    pub fn shutdown(mut self) {
        // The worker stops either way when its process is dropped.
        let _answered = self.session.shutdown();
    }
}

/// A string field of a JSON object.
fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// The text of a project file, for the underlined line of a diagnostic.
pub fn source_of(root: &Path, finding: &Finding) -> Option<String> {
    let path = &finding.location.as_ref()?.path;
    let path = Path::new(path);
    let full = if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    };
    std::fs::read_to_string(full).ok()
}

fn worker_stopped(log: &Path, why: &str) -> Failure {
    Failure::new(
        Finding::error(
            codes::WORKER_STOPPED,
            format!("The build worker stopped or could not start: {why}"),
        )
        .note(format!("its log: {}", log.display())),
    )
}

fn from_worker(root: &Path, log: &Path, error: WorkerError) -> Failure {
    match error {
        WorkerError::Refused {
            code,
            message,
            diagnostics,
            ..
        } => {
            let before: Vec<(Finding, Option<String>)> = diagnostics
                .iter()
                .filter_map(Finding::from_value)
                .map(|f| {
                    let source = source_of(root, &f);
                    (f, source)
                })
                .collect();
            let mut failure = if before.is_empty() {
                Failure::new(Finding::error(&code, message))
            } else {
                // The app's own diagnostics carry the story; the protocol code closes it.
                let mut before = before;
                let (last, source) = before.pop().unwrap_or_default();
                let mut f = Failure::new(last);
                f.source = source;
                f.before = before;
                f
            };
            if failure.finding.code.is_none() {
                failure.finding.code = Some(code);
            }
            failure
        }
        WorkerError::Exited => worker_stopped(log, "it exited"),
        WorkerError::Timeout(t) => worker_stopped(log, &format!("no answer in {}s", t.as_secs())),
        WorkerError::Malformed(line) => worker_stopped(log, &format!("it wrote {line:?}")),
        WorkerError::Io(e) => worker_stopped(log, &e.to_string()),
    }
}
