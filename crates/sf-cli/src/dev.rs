//! `stackforge dev`: the app in the Local Runtime, rebuilt on every change.
//!
//! The loop, like Convex's: Static Analyser, then `load` and `bundle` in the build worker, then
//! the Local Runtime serves that Bundle. A changed file runs it again (`invalidate` first) and
//! reloads the app; the dev data stays. A failed rebuild keeps the last good version running
//! and says why in one line. Ctrl+C stops everything.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use notify::RecursiveMode;
use notify_debouncer_full::{DebounceEventResult, new_debouncer};
use serde_json::json;
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_term::Term;
use sf_worker::Mode;

use crate::build::show;
use crate::cli::DevArgs;
use crate::codes;
use crate::failure::Failure;
use crate::pipeline::{self, Worker, source_of};
use crate::project::{Project, STATE_DIR};

pub fn run(term: &Term, args: &DevArgs, verbose: bool) -> Result<Exit, Failure> {
    let start = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let project = Project::find(&start)?;
    term.header(
        "dev",
        &format!("{} · Local Runtime", project.id),
        json!({ "app": project.id }),
    );
    let bun = crate::runtime::bun()?;
    let bundle_dir = project.state_dir().join("dev/bundle");

    let step = term.step("Starting", "Local Runtime, worker, SQLite");
    let mut worker = match Worker::start(&project, &bun, Mode::Dev) {
        Ok(w) => w,
        Err(failure) => {
            term.fail(step, "the build worker did not start");
            return Err(failure);
        }
    };
    let (modules, bundle) = match rebuild(&mut worker, &project.root, &bundle_dir) {
        Ok(built) => built,
        Err(Rebuild::Findings(findings)) => {
            term.fail(step, "the app has errors");
            show(term, &project.root, &findings);
            worker.shutdown();
            return Ok(term.end(Exit::Failed, json!({})));
        }
        Err(Rebuild::Failed(failure)) => {
            term.fail(step, "the first build failed");
            return Err(*failure);
        }
    };

    let sink_term = TermSink::new(term, verbose);
    let config = sf_serve::dev::DevConfig {
        project_root: project.root.clone(),
        bundle_dir: bundle.clone(),
        state_dir: Some(project.state_dir().join("dev")),
        port: args.port,
        js_runtime: bun.clone(),
        secrets: secrets(&project.root),
        as_person: args.as_person.clone(),
    };
    let handle = match sf_serve::dev::start(config, move |event| sink_term.event(event)) {
        Ok(handle) => handle,
        Err(error) => {
            term.fail(step, "the Local Runtime did not start");
            return Err(Failure::new(
                Finding::error(
                    codes::RUNTIME_FAILED,
                    format!("The Local Runtime could not start: {error}"),
                )
                .help("another `stackforge dev` may hold the port: try --port 0"),
            ));
        }
    };
    term.ok(step, &format!("{modules} · {STATE_DIR}/dev"));
    let url = handle.url();
    term.line("");
    term.link("App", url);
    term.link(
        "API",
        &format!("{}/api/<module.verb>", url.trim_end_matches('/')),
    );
    term.line("");
    term.line(&format!("  {}", term.paint().dim("Ctrl+C to stop")));
    term.line("");
    term.event(&json!({ "event": "ready", "url": url }));

    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    ctrlc::set_handler(move || flag.store(true, Ordering::Relaxed))
        .map_err(|e| Failure::bug(format!("cannot catch Ctrl+C: {e}")))?;

    let (tx, rx) = channel::<DebounceEventResult>();
    let mut debouncer = new_debouncer(Duration::from_millis(100), None, tx)
        .map_err(|e| Failure::bug(format!("cannot watch files: {e}")))?;
    debouncer
        .watch(&project.root, RecursiveMode::Recursive)
        .map_err(|e| Failure::bug(format!("cannot watch {}: {e}", project.root.display())))?;

    while !stop.load(Ordering::Relaxed) {
        let events = match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(Ok(events)) => events,
            Ok(Err(_)) | Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        let mut changed: Vec<String> = events
            .iter()
            .flat_map(|e| e.paths.iter())
            .filter_map(|p| relevant(&project.root, p))
            .collect();
        changed.sort();
        changed.dedup();
        if changed.is_empty() {
            continue;
        }
        let p = term.paint();
        for path in &changed {
            term.log(
                &format!("{} {}", p.cyan("↻"), p.dim(path)),
                json!({ "kind": "changed", "path": path }),
            );
        }
        let started = Instant::now();
        if let Err(failure) = worker.invalidate(&changed) {
            log_failure(term, &project.root, &failure.finding);
            break;
        }
        match rebuild(&mut worker, &project.root, &bundle_dir) {
            Ok((_, dir)) => match handle.reload(Some(dir)) {
                Ok(()) => term.log(
                    &format!(
                        "{} {}",
                        p.green("✓"),
                        p.dim(&format!(
                            "reloaded in {}",
                            sf_core::time::human(started.elapsed())
                        ))
                    ),
                    json!({ "kind": "reloaded", "ms": started.elapsed().as_millis() as u64 }),
                ),
                Err(error) => term.log(
                    &format!(
                        "{} {} {error}",
                        p.red("✗"),
                        p.red(codes::RUNTIME_FAILED)
                    ),
                    json!({ "kind": "error", "code": codes::RUNTIME_FAILED, "message": error.to_string() }),
                ),
            },
            Err(Rebuild::Findings(findings)) => {
                for finding in &findings {
                    log_failure(term, &project.root, finding);
                }
            }
            Err(Rebuild::Failed(failure)) => log_failure(term, &project.root, &failure.finding),
        }
    }

    drop(debouncer);
    handle.shutdown();
    worker.shutdown();
    term.line("");
    term.line(&format!(
        "  {}",
        term.paint()
            .dim("Stopped. The dev data stays in .stackforge/dev.")
    ));
    Ok(term.end(Exit::Done, json!({})))
}

enum Rebuild {
    /// The app has errors: diagnostics, the last good version keeps running.
    Findings(Vec<Finding>),
    Failed(Box<Failure>),
}

/// Analyze, load, bundle; the summary of what was read and the bundle folder.
fn rebuild(
    worker: &mut Worker,
    root: &Path,
    bundle_dir: &Path,
) -> Result<(String, PathBuf), Rebuild> {
    let analysis = pipeline::analyze(root).map_err(|f| Rebuild::Failed(Box::new(f)))?;
    if analysis.has_errors() {
        return Err(Rebuild::Findings(analysis.findings));
    }
    let loaded = worker.load(&analysis, &mut |_| {}).map_err(|f| {
        if f.before.is_empty() {
            Rebuild::Failed(Box::new(f))
        } else {
            let mut all: Vec<Finding> = f.before.into_iter().map(|(x, _)| x).collect();
            all.push(*f.finding);
            Rebuild::Findings(all)
        }
    })?;
    if loaded.findings.iter().any(Finding::is_error) {
        return Err(Rebuild::Findings(loaded.findings));
    }
    let bundled = worker
        .bundle(bundle_dir, false, true, &mut |_| {})
        .map_err(|f| Rebuild::Failed(Box::new(f)))?;
    Ok((analysis.summary(), bundled.dir))
}

/// The path to show for a changed file, or `None` for what is not the app's source.
fn relevant(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let first = relative.components().next()?.as_os_str().to_str()?;
    if first.starts_with('.') || first == "node_modules" || first == "dist" {
        return None;
    }
    let text = relative.to_str()?.replace('\\', "/");
    // public/ goes in the bundle as it is: any file there counts (images, fonts...).
    if first == "public" {
        return Some(text);
    }
    let wanted = [".ts", ".tsx", ".js", ".json", ".sql", ".css", ".html"];
    wanted.iter().any(|ext| text.ends_with(ext)).then_some(text)
}

/// One line for a failed rebuild: `✗ SF3001 message · file:line`.
fn log_failure(term: &Term, root: &Path, finding: &Finding) {
    let p = term.paint();
    let place = finding
        .location
        .as_ref()
        .map(|l| match l.line {
            Some(line) => format!(" · {}:{line}", l.path),
            None => format!(" · {}", l.path),
        })
        .unwrap_or_default();
    let code = finding.code.clone().unwrap_or_default();
    let mark = if finding.is_error() {
        p.red("✗")
    } else {
        p.yellow("▲")
    };
    term.log(
        &format!(
            "{mark} {} {}{}",
            p.red(&code),
            finding.message,
            p.dim(&place)
        ),
        json!({ "kind": "diagnostic", "code": code, "message": finding.message }),
    );
    if term.is_json() {
        term.diagnostic(finding, source_of(root, finding).as_deref());
    }
}

/// `.env.local` at the project root: `KEY=value` lines for the app's secrets in dev.
pub(crate) fn secrets(root: &Path) -> BTreeMap<String, String> {
    let Ok(text) = std::fs::read_to_string(root.join(".env.local")) else {
        return BTreeMap::new();
    };
    parse_env(&text)
}

fn parse_env(text: &str) -> BTreeMap<String, String> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| l.strip_prefix("export ").unwrap_or(l).split_once('='))
        .map(|(k, v)| {
            let v = v.trim();
            let unquoted = v
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| v.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
                .unwrap_or(v);
            (k.trim().to_owned(), unquoted.to_owned())
        })
        .collect()
}

/// Prints the Local Runtime's events as dev's live log.
struct TermSink {
    paint: sf_term::Paint,
    json: bool,
    verbose: bool,
    term: Term,
}

impl TermSink {
    fn new(term: &Term, verbose: bool) -> Self {
        Self {
            paint: term.paint(),
            json: term.is_json(),
            verbose,
            term: Term::new(term.mode()),
        }
    }

    fn event(&self, event: sf_serve::dev::DevEvent) {
        use sf_serve::dev::DevEvent;
        let p = self.paint;
        match event {
            DevEvent::AppLog { line, .. } => {
                self.term.log(&p.dim(&line), json!({ "kind": "app", "line": line }));
            }
            DevEvent::AppExited { status } => self.term.log(
                &format!("{} the app stopped ({status}); it restarts on the next change", p.red("✗")),
                json!({ "kind": "app_exited", "status": status }),
            ),
            DevEvent::Warning { message } => self.term.log(
                &format!("{} {message}", p.yellow("▲")),
                json!({ "kind": "warning", "message": message }),
            ),
            DevEvent::Served {
                method,
                path,
                status,
                ms,
            } if !path.starts_with("/__stackforge/") => {
                let shown = path.strip_prefix("/api/").unwrap_or(&path);
                let shown = shown.split('?').next().unwrap_or(shown);
                let code = status.to_string();
                let code = if status < 400 { p.green(&code) } else { p.red(&code) };
                self.term.log(
                    &format!(
                        "{}{} {code} {}",
                        sf_term::pad(&method, 6),
                        sf_term::pad(shown, 24),
                        p.dim(&format!("{}ms", ms.round()))
                    ),
                    json!({ "kind": "request", "method": method, "path": path, "status": status, "ms": ms }),
                );
            }
            DevEvent::HostCall {
                op,
                resource,
                code,
                ms,
            } if self.verbose || self.json || code.is_some() => {
                let ok = code.is_none();
                let status = match code {
                    None => p.green("ok"),
                    Some(code) => p.red(code),
                };
                self.term.log(
                    &format!(
                        "{}{} {status} {}",
                        sf_term::pad(&op, 16),
                        p.dim(&sf_term::pad(resource.as_deref().unwrap_or(""), 14)),
                        p.dim(&format!("{ms:.1}ms"))
                    ),
                    json!({ "kind": "host_call", "op": op, "resource": resource, "ok": ok, "code": code, "ms": ms }),
                );
            }
            DevEvent::Mail {
                message_id,
                to,
                subject,
                path,
            } => {
                let file = path.as_ref().map(|p| p.display().to_string());
                self.term.log(
                    &format!(
                        "{} mail to {} {}{}",
                        p.green("✉"),
                        to.join(", "),
                        p.bold(&format!("\"{subject}\"")),
                        file.as_deref().map(|f| format!("\n  {}", p.dim(f))).unwrap_or_default()
                    ),
                    json!({ "kind": "mail", "message_id": message_id, "to": to, "subject": subject, "path": file }),
                );
            }
            DevEvent::Notification { person, title, link } => self.term.log(
                &format!(
                    "{} notification to {person} {} {}",
                    p.green("•"),
                    p.bold(&format!("\"{title}\"")),
                    p.dim(link.as_deref().unwrap_or(""))
                ),
                json!({ "kind": "notification", "person": person, "title": title, "link": link }),
            ),
            DevEvent::Migrated { database, name } => self.term.log(
                &format!("{} migration {} {}", p.green("+"), database, p.dim(&name)),
                json!({ "kind": "migration", "database": database, "name": name }),
            ),
            DevEvent::Fired { source, name, run_id, ok } if self.verbose || self.json || !ok => self.term.log(
                &format!("{} {source} {name} {}", if ok { p.green("↻") } else { p.red("✗") }, p.dim(&run_id)),
                json!({ "kind": "fired", "source": source, "name": name, "run_id": run_id, "ok": ok }),
            ),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{parse_env, relevant};
    use std::path::Path;

    #[test]
    fn watches_only_the_source() {
        let root = Path::new("/p");
        assert_eq!(
            relevant(root, Path::new("/p/modules/a/x.action.ts")).as_deref(),
            Some("modules/a/x.action.ts")
        );
        assert_eq!(
            relevant(root, Path::new("/p/.stackforge/dev/bundle/x.js")),
            None
        );
        assert_eq!(
            relevant(root, Path::new("/p/node_modules/x/index.ts")),
            None
        );
        assert_eq!(relevant(root, Path::new("/p/notes.txt")), None);
        assert_eq!(
            relevant(root, Path::new("/p/public/logo.png")).as_deref(),
            Some("public/logo.png")
        );
    }

    #[test]
    fn reads_env_files() {
        let env = parse_env("# c\nA=1\nexport B=\"two\"\nC='3'\n\n");
        assert_eq!(env["A"], "1");
        assert_eq!(env["B"], "two");
        assert_eq!(env["C"], "3");
    }
}
