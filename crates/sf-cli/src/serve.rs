//! `stackforge serve`: an Organization on this computer. Several apps, built from their project
//! folders, behind one front door with members who sign in: each app at
//! `<app>.<domain>:<port>`, sign-in at `sign-in.<domain>`, the MCP address at `mcp.<domain>`.
//!
//! Its first admin is the address given with `--admin`, put in the admin team on the first
//! start. Mail does not leave the computer yet: each mail is written to `outbox/` and shown in
//! the terminal, sign-in codes and invitation links included. The data stays in the state
//! folder from one start to the next. Ctrl+C stops everything.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::json;
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_serve::serve::{AppConfig, ServeConfig, ServeEvent, quick_policy, serve};
use sf_serve::sign_in::SignInConfig;
use sf_term::Term;
use sf_worker::Mode;

use crate::build::show;
use crate::cli::ServeArgs;
use crate::codes;
use crate::failure::Failure;
use crate::pipeline::{self, Worker};
use crate::project::Project;

/// An app's process stops after this long without a request; the next one starts it again.
const IDLE_STOP: Duration = Duration::from_secs(15 * 60);

pub fn run(term: &Term, args: &ServeArgs) -> Result<Exit, Failure> {
    let projects = args
        .apps
        .iter()
        .map(|dir| Project::find(dir))
        .collect::<Result<Vec<_>, _>>()?;
    let mut labels = BTreeSet::new();
    for project in &projects {
        if !labels.insert(project.short_name().to_owned()) {
            return Err(Failure::new(
                Finding::error(
                    codes::RUNTIME_FAILED,
                    format!(
                        "Two apps answer at `{}.{}`: each app needs its own name.",
                        project.short_name(),
                        args.domain
                    ),
                )
                .help("an app's address is the part of its id after the owner"),
            ));
        }
    }
    let state_dir = absolute(
        args.state
            .as_deref()
            .unwrap_or_else(|| Path::new(".stackforge/serve")),
    );
    term.header(
        "serve",
        &format!("{} · {} apps", args.name, projects.len()),
        json!({ "organization": args.name, "apps": labels }),
    );
    let bun = crate::runtime::bun()?;

    let mut apps = Vec::new();
    for project in &projects {
        let step = term.step(project.short_name(), "building");
        match build(term, project, &bun, &state_dir) {
            Ok(Some((summary, dir))) => {
                term.ok(step, &summary);
                apps.push(AppConfig {
                    name: project.short_name().to_owned(),
                    bundle_dir: dir,
                    secrets: crate::dev::secrets(&project.root),
                    always_on: false,
                });
            }
            Ok(None) => {
                term.fail(step, "the app has errors");
                return Ok(term.end(Exit::Failed, json!({ "app": project.id })));
            }
            Err(failure) => {
                term.fail(step, "the build failed");
                return Err(failure);
            }
        }
    }

    let step = term.step("Starting", "front door, sign-in, apps");
    let printer = Printer::new(term);
    let config = ServeConfig {
        server: None,
        apps,
        state_dir: state_dir.clone(),
        listen: ([127, 0, 0, 1], args.port).into(),
        base_domain: Some(args.domain.clone()),
        js_runtime: bun,
        policy: quick_policy(Some(IDLE_STOP)),
        trust: None,
        install: None,
        sign_in: Some(SignInConfig {
            scheme: "http".into(),
            org_name: args.name.clone(),
            mcp_tools: if args.classic_mcp {
                sf_serve::McpTools::Classic
            } else {
                sf_serve::McpTools::Code
            },
            ..SignInConfig::default()
        }),
    };
    let server = match serve(config, move |event| printer.event(event)) {
        Ok(server) => server,
        Err(error) => {
            term.fail(step, "the server did not start");
            return Err(Failure::new(
                Finding::error(
                    codes::RUNTIME_FAILED,
                    format!("The server could not start: {error}"),
                )
                .help("another server may hold the port: try --port 0"),
            ));
        }
    };
    let Some(org) = server.org() else {
        return Err(Failure::bug("the server has no Organization"));
    };
    let admin = first_admin(org, &args.admin)?;
    term.ok(step, &shown(&state_dir));

    let url = server.url().to_owned();
    let port = url.rsplit(':').next().unwrap_or_default().to_owned();
    let origin = |label: &str| format!("http://{label}.{}:{port}", args.domain);
    term.line("");
    let mut addresses = BTreeMap::new();
    for label in &labels {
        term.link(label, &format!("{}/", origin(label)));
        addresses.insert(label.clone(), format!("{}/", origin(label)));
    }
    term.link("MCP", &format!("{}/mcp", origin("mcp")));
    term.line("");
    term.line(&format!(
        "  Sign in as {}: the code is shown here.",
        term.paint().bold(&args.admin)
    ));
    term.line(&format!(
        "  {}",
        term.paint()
            .dim("Ctrl+C to stop. The data stays in the state folder.")
    ));
    term.line("");
    term.event(&json!({
        "event": "ready",
        "url": url,
        "apps": addresses,
        "sign_in": origin(sf_serve::sign_in::SIGN_IN_LABEL),
        "admin": admin,
    }));

    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    ctrlc::set_handler(move || flag.store(true, Ordering::Relaxed))
        .map_err(|e| Failure::bug(format!("cannot catch Ctrl+C: {e}")))?;
    while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(200));
    }
    server.shutdown();
    term.line("");
    term.line(&format!(
        "  {}",
        term.paint()
            .dim("Stopped. The data stays in the state folder.")
    ));
    Ok(term.end(Exit::Done, json!({})))
}

/// Analyze, load and bundle one app into the state folder: its summary and bundle folder, or
/// `None` once its errors are shown.
fn build(
    term: &Term,
    project: &Project,
    bun: &Path,
    state_dir: &Path,
) -> Result<Option<(String, PathBuf)>, Failure> {
    let analysis = pipeline::analyze(&project.root)?;
    if analysis.has_errors() {
        show(term, &project.root, &analysis.findings);
        return Ok(None);
    }
    let mut worker = Worker::start(project, bun, Mode::Build)?;
    let loaded = worker.load(&analysis, &mut |_| {})?;
    if loaded.findings.iter().any(Finding::is_error) {
        show(term, &project.root, &loaded.findings);
        worker.shutdown();
        return Ok(None);
    }
    let out = state_dir.join("bundles").join(project.short_name());
    let bundled = worker.bundle(&out, true, true, &mut |_| {})?;
    worker.shutdown();
    Ok(Some((
        format!(
            "{} {} · {}",
            project.id,
            project.version,
            analysis.summary()
        ),
        bundled.dir,
    )))
}

/// The person of `email`, put in the admin team: created on the first start.
pub fn first_admin(org: &sf_serve::sign_in::Org, email: &str) -> Result<String, Failure> {
    let members = org.members();
    let failed = |e: &dyn std::fmt::Display| {
        Failure::new(Finding::error(
            codes::RUNTIME_FAILED,
            format!("The first admin could not be set: {e}"),
        ))
    };
    let people = members.people().map_err(|e| failed(&e))?;
    let id = match people.iter().find(|p| p.email.eq_ignore_ascii_case(email)) {
        Some(person) if person.teams.iter().any(|t| t == "admin") => return Ok(person.id.clone()),
        Some(person) => person.id.clone(),
        None => members
            .add_person(email, None, false, now())
            .map_err(|e| failed(&e))?,
    };
    members.add_to_team("admin", &id).map_err(|e| failed(&e))?;
    Ok(id)
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_secs()).ok())
        .unwrap_or_default()
}

fn absolute(path: &Path) -> PathBuf {
    if path.is_absolute() {
        return path.to_path_buf();
    }
    std::env::current_dir().map_or_else(|_| path.to_path_buf(), |dir| dir.join(path))
}

fn shown(path: &Path) -> String {
    path.display().to_string()
}

/// Prints the server's events: mail in full, what went wrong in each app, and every request
/// with `--verbose`.
struct Printer {
    paint: sf_term::Paint,
    term: Term,
}

impl Printer {
    fn new(term: &Term) -> Self {
        Self {
            paint: term.paint(),
            term: Term::new(term.mode()),
        }
    }

    fn event(&self, event: ServeEvent) {
        use sf_serve::dev::DevEvent;
        let p = self.paint;
        match event {
            ServeEvent::Mail(mail) => {
                let indented: String = mail
                    .text
                    .lines()
                    .map(|l| format!("\n  {}", p.dim(l)))
                    .collect();
                self.term.log(
                    &format!(
                        "{} mail to {} {}{indented}",
                        p.green("✉"),
                        mail.to,
                        p.bold(&format!("\"{}\"", mail.subject))
                    ),
                    json!({
                        "kind": "mail",
                        "to": mail.to,
                        "subject": mail.subject,
                        "text": mail.text,
                        "path": mail.path.map(|f| f.display().to_string()),
                    }),
                );
            }
            ServeEvent::App { app, event } => match event {
                DevEvent::AppLog { line, .. } => self.term.log(
                    &format!("{} {}", p.cyan(&app), p.dim(&line)),
                    json!({ "kind": "app", "app": app, "line": line }),
                ),
                DevEvent::Warning { message } => self.term.log(
                    &format!("{} {} {message}", p.yellow("▲"), p.cyan(&app)),
                    json!({ "kind": "warning", "app": app, "message": message }),
                ),
                DevEvent::Served {
                    method,
                    path,
                    status,
                    ms,
                } if status >= 500 => self.term.log(
                    &format!(
                        "{} {} {method} {path} {}",
                        p.red(&status.to_string()),
                        p.cyan(&app),
                        p.dim(&format!("{}ms", ms.round()))
                    ),
                    json!({ "kind": "request", "app": app, "method": method, "path": path, "status": status }),
                ),
                _ => {}
            },
            ServeEvent::AppStopped { app, reason } => {
                let reason = format!("{reason:?}");
                self.term.log(
                    &format!("{} {} stopped ({reason})", p.dim("·"), p.cyan(&app)),
                    json!({ "kind": "app_stopped", "app": app, "reason": reason }),
                );
            }
            ServeEvent::Integrity { status, .. } => self.term.log(
                &format!("{} runtime: {status}", p.dim("·")),
                json!({ "kind": "integrity", "status": status }),
            ),
            ServeEvent::Listening { .. } | ServeEvent::Server(_) => {}
        }
    }
}
