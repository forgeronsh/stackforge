//! `stackforge logs`, `metrics` and `errors` on what a host left in its folder: the project's
//! own (`stackforge dev`) and an app of a server.

#![cfg(test)]

use std::io::{BufRead as _, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};
use sf_host::{AppError, Clock, RunEnd, RunStart, TELEMETRY_FILE, Telemetry};

fn command(dir: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_stackforge"));
    command.args(args).current_dir(dir);
    command
}

fn json_of(dir: &Path, args: &[&str]) -> (i32, Vec<Value>) {
    let output = command(dir, args).arg("--json").output().unwrap();
    let events = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    (output.status.code().unwrap(), events)
}

fn text_of(dir: &Path, args: &[&str]) -> String {
    let output = command(dir, args).env("NO_COLOR", "1").output().unwrap();
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    assert!(output.status.success(), "{args:?}: {text}");
    text
}

fn ids(events: &[Value]) -> Vec<&str> {
    events
        .iter()
        .filter(|e| e["event"] == "run")
        .map(|e| e["id"].as_str().unwrap())
        .collect()
}

fn project(root: &Path) {
    std::fs::write(
        root.join("app.ts"),
        "export default app({ id: \"moreau.crm\" });\n",
    )
    .unwrap();
    std::fs::write(root.join("package.json"), "{ \"version\": \"1.0.0\" }\n").unwrap();
}

fn store(folder: &Path) -> Telemetry {
    std::fs::create_dir_all(folder).unwrap();
    Telemetry::file(&folder.join(TELEMETRY_FILE), Clock::System, "1.0.0").unwrap()
}

/// One request that logs a line and ends, one job that fails.
fn two_runs(telemetry: &Telemetry) {
    let request = RunStart::request("req_1", "/api/deals.move", Some("per_1".to_owned()));
    telemetry.open(&request);
    let now = "2026-12-24T10:00:00.000Z";
    telemetry.write(
        Some("req_1"),
        &json!({ "lines": [{ "at": now, "level": "info", "message": "moved\u{1b}[2J", "fields": { "deal": "d_1" } }] }),
    );
    telemetry.close(
        &request,
        &RunEnd {
            status: Some(200),
            ..RunEnd::default()
        },
        12.0,
    );
    let job = RunStart {
        id: "job_1".to_owned(),
        kind: "cron",
        name: "digest".to_owned(),
        ..RunStart::default()
    };
    telemetry.open(&job);
    telemetry.close(
        &job,
        &RunEnd {
            error: Some(AppError {
                kind: "TypeError".to_owned(),
                message: "no owner".to_owned(),
                stack: Some("TypeError: no owner\n    at digest (jobs/digest.ts:4:2)".to_owned()),
            }),
            ..RunEnd::default()
        },
        40.0,
    );
}

#[test]
fn reads_what_dev_kept() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    project(root);

    // Never ran: said, with what to do.
    let (code, events) = json_of(root, &["logs"]);
    assert_eq!(code, 1, "{events:?}");

    let telemetry = store(&root.join(".stackforge/dev/data"));
    two_runs(&telemetry);
    telemetry.flush();

    // The host still runs: its log is read beside it, the oldest first.
    let (code, events) = json_of(root, &["logs"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(ids(&events), ["req_1", "job_1"]);
    let (_, events) = json_of(root, &["logs", "--failed"]);
    assert_eq!(ids(&events), ["job_1"]);
    let (_, events) = json_of(root, &["logs", "--kind", "api", "--since", "15m"]);
    assert_eq!(ids(&events), ["req_1"]);
    let (_, events) = json_of(root, &["logs", "--until", "1h"]);
    assert!(ids(&events).is_empty());
    let (_, events) = json_of(root, &["logs", "-n", "1"]);
    assert_eq!(ids(&events), ["job_1"]);
    assert_eq!(events.last().unwrap()["more"], true);

    let text = text_of(root, &["logs"]);
    assert!(
        text.contains("deals.move") || text.contains("/api/deals.move"),
        "{text}"
    );
    assert!(text.contains(r#"moved\u{1b}[2J {"deal":"d_1"}"#), "{text}");
    assert!(text.contains("TypeError: no owner"), "{text}");

    let text = text_of(root, &["logs", "--run", "job_1"]);
    assert!(text.contains("at digest (jobs/digest.ts:4:2)"), "{text}");
    let (code, _) = json_of(root, &["logs", "--run", "nothing"]);
    assert_eq!(code, 1);
    // Said by the command line, before anything is read.
    let (code, _) = json_of(root, &["logs", "--level", "loud"]);
    assert_eq!(code, 2);

    let (code, events) = json_of(root, &["metrics", "--by", "minute"]);
    assert_eq!(code, 0);
    let metrics = events.iter().find(|e| e["event"] == "metrics").unwrap();
    assert_eq!(metrics["total"]["runs"], 2, "{metrics}");
    assert_eq!(metrics["total"]["errors"], 1, "{metrics}");
    assert!(text_of(root, &["metrics"]).contains("cron digest"));

    let (_, events) = json_of(root, &["errors"]);
    let group = events.iter().find(|e| e["event"] == "error-group").unwrap();
    assert_eq!(group["type"], "TypeError");
    assert_eq!(group["last_run"], "job_1");
    assert!(text_of(root, &["errors", "--stack"]).contains("jobs/digest.ts:4:2"));
}

#[test]
fn follows_what_happens_next() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    project(root);
    let telemetry = store(&root.join(".stackforge/dev/data"));
    let mut child = command(root, &["logs", "--follow", "--json"])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    // The header is out: from here on, everything is new.
    let _header = lines.next().unwrap().unwrap();
    two_runs(&telemetry);
    let mut seen = Vec::new();
    while !seen.contains(&"job_1".to_owned()) {
        let event: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
        if event["event"] == "run" {
            seen.push(event["id"].as_str().unwrap().to_owned());
        }
    }
    child.kill().unwrap();
    let _status = child.wait().unwrap();
    assert!(seen.contains(&"req_1".to_owned()), "{seen:?}");
}

#[test]
fn reads_an_app_of_a_server() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    two_runs(&store(&root.join("state/apps/notes/data")));
    // No project here: the app is named.
    let (code, events) = json_of(root, &["logs", "notes", "--state", "state"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(ids(&events).len(), 2);
    let (code, _) = json_of(root, &["logs", "crm", "--state", "state"]);
    assert_eq!(code, 1);
    let (code, _) = json_of(root, &["logs", "../notes", "--state", "state"]);
    assert_eq!(code, 1);
}
