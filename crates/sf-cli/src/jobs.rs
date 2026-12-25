//! `stackforge jobs`: the jobs of the app that `stackforge dev` runs in another terminal. A cron
//! that fires at night is run now, with its ticket and its durable steps, as the host would.

use std::path::Path;

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_serve::dev::default_state_dir;
use sf_serve::dev_control::{AskError, ask};
use sf_term::Term;

use crate::cli::{JobsArgs, JobsCommand};
use crate::codes;
use crate::failure::Failure;
use crate::project::Project;

pub fn run(term: &Term, args: &JobsArgs) -> Result<Exit, Failure> {
    match &args.command {
        None => list(term, args.dir.as_deref()),
        Some(JobsCommand::Run(run)) => run_now(term, run.dir.as_deref(), &run.name),
    }
}

pub(crate) fn ask_dev(dir: Option<&Path>, path: &str, body: &Value) -> Result<Value, Failure> {
    let project = Project::find(dir.unwrap_or_else(|| Path::new(".")))?;
    ask(&default_state_dir(&project.root), path, body).map_err(|error| {
        let help = match error {
            AskError::NotRunning => "start it in another terminal: stackforge dev",
            AskError::Refused(_) | AskError::Failed(_) => match path {
                "/jobs/run" => "the app's jobs: stackforge jobs",
                _ => "what runs is in the terminal of `stackforge dev`",
            },
        };
        Failure::new(Finding::error(codes::NO_DEV, error.to_string()).help(help))
    })
}

pub(crate) fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

pub(crate) fn items<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn list(term: &Term, dir: Option<&Path>) -> Result<Exit, Failure> {
    let jobs = ask_dev(dir, "/jobs", &json!({}))?;
    let (crons, schedules) = (items(&jobs, "crons"), items(&jobs, "schedules"));
    if crons.is_empty() && schedules.is_empty() {
        term.line("The app declares no job.");
    }
    for cron in crons {
        term.line(&format!(
            "{} {} next {}",
            sf_term::pad(text(cron, "name"), 32),
            sf_term::pad(
                &format!("{} {}", text(cron, "cron"), text(cron, "timezone")),
                28
            ),
            text(cron, "next_at"),
        ));
    }
    for schedule in schedules {
        let timers = items(schedule, "timers");
        let next = timers.first().map_or_else(
            || "no timer waits".to_owned(),
            |t| format!("{} waiting, next {}", timers.len(), text(t, "run_at")),
        );
        term.line(&format!(
            "{} {} {next}",
            sf_term::pad(text(schedule, "name"), 32),
            sf_term::pad("timers", 28),
        ));
    }
    Ok(term.end(Exit::Done, jobs))
}

fn run_now(term: &Term, dir: Option<&Path>, name: &str) -> Result<Exit, Failure> {
    let ran = ask_dev(dir, "/jobs/run", &json!({ "name": name }))?;
    if text(&ran, "kind") == "schedule" {
        term.line(&match ran.get("timers").and_then(Value::as_u64) {
            Some(1) => "1 timer runs now: see the terminal of `stackforge dev`.".to_owned(),
            Some(n) if n > 1 => {
                format!("{n} timers run now: see the terminal of `stackforge dev`.")
            }
            _ => format!("No timer of `{name}` waits: the app sets them."),
        });
        return Ok(term.end(Exit::Done, ran));
    }
    if let Some(error) = ran.get("error").and_then(Value::as_str) {
        return Err(Failure::new(
            Finding::error(codes::NO_DEV, format!("`{name}` ran and failed: {error}"))
                .help("the app's own lines are in the terminal of `stackforge dev`"),
        ));
    }
    term.line(&format!("`{name}` ran."));
    Ok(term.end(Exit::Done, ran))
}
