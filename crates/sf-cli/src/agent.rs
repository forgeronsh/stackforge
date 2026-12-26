//! `stackforge agent`: opens a private network to an Organization in the cloud. It calls out, so
//! nothing is to open in the firewall, and it reaches only what its file names.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::json;
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_host::{AgentTarget, Connection, ConnectionAuth};
use sf_serve::agent::{AgentConfig, AgentEvent, check, run as run_agent};
use sf_term::Term;

use crate::cli::{AgentArgs, AgentCommand};
use crate::codes;
use crate::failure::Failure;

/// Where a Linux machine keeps it.
pub const DEFAULT_PATH: &str = "/etc/stackforge/agent.toml";

/// The agent's file. It holds no secret: a password or a token is in a file of its own that it
/// names. An unknown or misspelt setting is refused, never ignored.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentFile {
    /// The address Administration gives with the token.
    url: String,
    /// Without it, the token comes from `STACKFORGE_AGENT_TOKEN`.
    token_file: Option<PathBuf>,
    /// What the agent may reach, by the name a connector uses (`agent://<agent>/<name>`).
    targets: BTreeMap<String, TargetTable>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TargetTable {
    url: String,
    username: Option<String>,
    password_file: Option<PathBuf>,
    token_file: Option<PathBuf>,
    /// The header the token goes in, when it is not `Authorization: Bearer`.
    header: Option<String>,
    #[serde(default)]
    write: bool,
}

pub fn run(term: &Term, args: &AgentArgs) -> Result<Exit, Failure> {
    let path = &args.config;
    let text = std::fs::read_to_string(path).map_err(|e| Failure::io(path, &e))?;
    let file: AgentFile =
        toml::from_str(&text).map_err(|e| wrong(path, e.to_string().trim_end()))?;
    let targets = file
        .targets
        .iter()
        .map(|(name, table)| Ok((name.clone(), target(path, name, table)?)))
        .collect::<Result<BTreeMap<_, _>, Failure>>()?;
    match args.command {
        AgentCommand::Check => Ok(answers(term, &targets)),
        AgentCommand::Start => start(term, path, file, targets),
    }
}

fn target(path: &Path, name: &str, table: &TargetTable) -> Result<AgentTarget, Failure> {
    let at = |why: &str| wrong(path, format!("[targets.{name}] {why}"));
    let auth = match (
        &table.username,
        &table.password_file,
        &table.token_file,
        &table.header,
    ) {
        (None, None, None, None) => ConnectionAuth::None,
        (Some(username), password, None, None) => ConnectionAuth::Basic {
            username: username.clone(),
            password: password
                .as_deref()
                .map_or_else(|| Ok(String::new()), |file| secret(path, file))?,
        },
        (None, None, Some(token), None) => ConnectionAuth::Bearer {
            token: secret(path, token)?,
        },
        (None, None, Some(token), Some(name)) => ConnectionAuth::Header {
            name: name.clone(),
            value: secret(path, token)?,
        },
        _ => {
            return Err(at(
                "gives either username and password_file, or token_file (and header)",
            ));
        }
    };
    let target = AgentTarget {
        connection: Connection {
            url: table.url.clone(),
            auth,
            account: None,
        },
        write: table.write,
    };
    target.host().map_err(|why| at(&why))?;
    Ok(target)
}

/// What a file of a secret holds; its path is relative to the agent's file.
fn secret(path: &Path, file: &Path) -> Result<String, Failure> {
    let full = path.parent().unwrap_or(Path::new("")).join(file);
    std::fs::read_to_string(&full)
        .map(|text| text.trim_end_matches(['\r', '\n']).to_owned())
        .map_err(|e| Failure::io(&full, &e))
}

fn answers(term: &Term, targets: &BTreeMap<String, AgentTarget>) -> Exit {
    let p = term.paint();
    let mut exit = Exit::Done;
    for (name, answer) in check(targets) {
        let (text, why) = match answer {
            Ok(()) => (format!("{} {name}", p.green("✓")), None),
            Err(why) => {
                exit = Exit::Failed;
                (format!("{} {name}: {why}", p.red("✗")), Some(why))
            }
        };
        term.log(
            &text,
            json!({ "kind": "target", "target": name, "ok": why.is_none(), "why": why }),
        );
    }
    term.end(exit, json!({}))
}

fn start(
    term: &Term,
    path: &Path,
    file: AgentFile,
    targets: BTreeMap<String, AgentTarget>,
) -> Result<Exit, Failure> {
    let token = match &file.token_file {
        Some(token) => secret(path, token)?,
        None => std::env::var("STACKFORGE_AGENT_TOKEN").map_err(|_| {
            wrong(
                path,
                "name the file of the token (token_file), or set STACKFORGE_AGENT_TOKEN",
            )
        })?,
    };
    term.header(
        "agent",
        &format!("{} · {} targets", file.url, targets.len()),
        json!({ "url": file.url, "targets": targets.keys().collect::<Vec<_>>() }),
    );
    let printer = Term::new(term.mode());
    let config = AgentConfig {
        url: file.url,
        token,
        targets,
    };
    run_agent(config, move |event| print(&printer, &event)).map_err(|error| {
        Failure::new(Finding::error(
            codes::RUNTIME_FAILED,
            format!("The agent stopped: {error}"),
        ))
    })?;
    Ok(term.end(Exit::Done, json!({})))
}

fn print(term: &Term, event: &AgentEvent) {
    let p = term.paint();
    match event {
        AgentEvent::Connected => term.log("connected", json!({ "kind": "connected" })),
        AgentEvent::Away { why, wait } => term.log(
            &format!(
                "{} {why}; next try in {} s",
                p.yellow("▲"),
                wait.as_secs_f32().ceil()
            ),
            json!({ "kind": "away", "why": why, "wait_ms": wait.as_millis() }),
        ),
        AgentEvent::Answered {
            target,
            refused,
            took,
        } => term.log(
            &format!(
                "{} {} {}",
                p.cyan(target),
                refused.unwrap_or("ok"),
                p.dim(&format!("{} ms", took.as_millis()))
            ),
            json!({ "kind": "call", "target": target, "refused": refused, "ms": took.as_millis() }),
        ),
    }
}

fn wrong(path: &Path, why: impl std::fmt::Display) -> Failure {
    Failure::new(Finding::error(
        codes::IO,
        format!("{}: {why}", path.display()),
    ))
}
