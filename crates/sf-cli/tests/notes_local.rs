//! Phase 1, the Notes reference app end to end with the real binary: `create` a project from
//! the notes template (catalog/notes, embedded at compile time), run its own tests, `build` it,
//! then `dev` it in the Local Runtime and go through a note's life over HTTP.
//!
//! It needs Bun, as the CI has: it never skips.

#![cfg(test)]

mod common;

use std::process::Command;
use std::time::Duration;

use common::{DevProcess, end, http, mcp, repo, stackforge};

/// `PROTO_<TOOL>_VERSION` for each tool of the repository's .prototools (bun, node...).
fn pinned_tools() -> Vec<(String, String)> {
    let tools = std::fs::read_to_string(repo().join(".prototools")).unwrap();
    tools
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| {
            let (name, value) = l.split_once('=')?;
            let version = value.split('"').nth(1)?;
            Some((
                format!("PROTO_{}_VERSION", name.trim().to_uppercase()),
                version.to_owned(),
            ))
        })
        .collect()
}

#[test]
fn create_test_build_and_dev_the_notes_app() {
    let work = tempfile::tempdir().unwrap();

    let (code, events) = stackforge(
        work.path(),
        &[
            "create",
            "team-notes",
            "--template",
            "notes",
            "--owner",
            "me",
        ],
    );
    assert_eq!(code, 0, "create: {events:#?}");
    assert_eq!(end(&events)["app"], "local.team-notes");
    let project = work.path().join("team-notes");

    // The app's own tests pass in the new project, outside the repository. A proto shim of Bun
    // or Node finds no version outside a folder with .prototools: give them the repository's.
    let tests = Command::new("bun")
        .args(["run", "test"])
        .current_dir(&project)
        .envs(pinned_tools())
        .output()
        .unwrap();
    assert!(
        tests.status.success(),
        "the notes tests: {}{}",
        String::from_utf8_lossy(&tests.stdout),
        String::from_utf8_lossy(&tests.stderr)
    );

    let (code, events) = stackforge(&project, &["build"]);
    assert_eq!(code, 0, "build: {events:#?}");
    let sfb = end(&events)["bundle"].as_str().unwrap().to_owned();
    let files = sf_bundle::read_sfb(std::path::Path::new(&sfb)).unwrap();
    let manifest: serde_json::Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    let permissions = manifest["permissions"].to_string();
    assert!(permissions.contains("jobs.background"), "{permissions}");
    assert!(permissions.contains("mcp.expose"), "{permissions}");

    let mut dev = DevProcess::start(&project);
    let url = dev.ready_url(Duration::from_secs(120));
    let post = |path: &str, body: &str| http(&url, "POST", &format!("/api/{path}"), Some(body));

    let created = post(
        "notes.create",
        r#"{"title":"Weekly meeting","body":"Agenda: Q1 plan","tags":["Team","q1"]}"#,
    );
    assert_eq!(created["ok"], true, "{created}");
    assert_eq!(created["result"]["tags"], serde_json::json!(["team", "q1"]));
    let id = created["result"]["id"].as_str().unwrap().to_owned();
    let note = |body: &str| format!(r#"{{"noteId":"{id}"{body}}}"#);

    let pinned = post("notes.pin", &note(""));
    assert_eq!(pinned["result"]["pinned"], true, "{pinned}");
    let found = http(
        &url,
        "GET",
        "/api/notes.list?input=%7B%22search%22%3A%22agenda%22%7D",
        None,
    );
    assert_eq!(found["result"][0]["id"], id.as_str(), "{found}");

    let refused = post("notes.delete", &note(""));
    assert_eq!(refused["error"]["code"], "CONFLICT", "{refused}");
    let trashed = post("notes.trash", &note(""));
    assert!(trashed["result"]["trashedAt"].is_string(), "{trashed}");
    let restored = post("notes.restore", &note(""));
    assert!(restored["result"]["trashedAt"].is_null(), "{restored}");
    let _trashed = post("notes.trash", &note(""));
    let deleted = post("notes.delete", &note(""));
    assert_eq!(deleted["result"]["deleted"], true, "{deleted}");
    let tags = http(&url, "GET", "/api/notes.tags?input=%7B%7D", None);
    assert_eq!(tags["result"], serde_json::json!([]), "{tags}");

    // MCP: an assistant sees the notes as tools and writes one.
    let tools = mcp(&url, "tools/list", "{}", None);
    let names = tools["result"]["tools"].to_string();
    for tool in ["notes_create", "notes_list", "notes_trash", "notes_tags"] {
        assert!(names.contains(tool), "{tool}: {tools}");
    }
    let called = mcp(
        &url,
        "tools/call",
        r#"{"name":"notes_create","arguments":{"title":"From Claude"}}"#,
        Some("notes_create"),
    );
    assert_eq!(
        called["result"]["structuredContent"]["title"], "From Claude",
        "{called}"
    );

    // The nightly job, listed and run now from another terminal.
    let (code, events) = stackforge(&project, &["jobs"]);
    assert_eq!(code, 0, "{events:#?}");
    let cron = &end(&events)["crons"][0];
    assert_eq!(cron["name"], "empty-trash", "{events:#?}");
    let (code, events) = stackforge(&project, &["jobs", "run", "empty-trash"]);
    assert_eq!(code, 0, "{events:#?}");
    assert_eq!(end(&events)["ok"], true, "{events:#?}");
    let soon = Duration::from_secs(60);
    let fired = dev.wait("the job", soon, |e| e["kind"] == "fired");
    assert_eq!(fired["name"], "empty-trash", "{fired}");
    let (code, events) = stackforge(&project, &["jobs", "run", "nothing"]);
    assert_eq!(code, 1);
    assert!(events.iter().any(|e| e["code"] == "SF0020"), "{events:#?}");

    // A call that fails, as asked from another terminal, then goes through again.
    let list = || http(&url, "GET", "/api/notes.list?input=%7B%7D", None);
    let fail = |args: &[&str]| stackforge(&project, &[&["simulate", "fail"], args].concat());
    let (code, events) = fail(&["database.*", "--times", "1", "--error", "timeout"]);
    assert_eq!(code, 0, "{events:#?}");
    let (_, events) = fail(&[]);
    assert_eq!(end(&events)["faults"][0]["hits"], 0, "{events:#?}");
    let failed = list();
    assert_eq!(failed["error"]["code"], "UNAVAILABLE", "{failed}");
    assert_eq!(list()["ok"], true);
    assert_eq!(fail(&["database.query"]).0, 0);
    assert_eq!(list()["ok"], false);
    assert_eq!(end(&fail(&["--clear"]).1)["cleared"], 2);
    assert_eq!(list()["ok"], true);
    let (code, events) = fail(&["mail.send"]);
    assert_eq!(code, 1);
    assert!(events.iter().any(|e| e["code"] == "SF0020"), "{events:#?}");

    // The people of the project, read again without a build.
    std::fs::write(
        project.join(".stackforge/people.json"),
        r#"{ "people": {} }"#,
    )
    .unwrap();
    let changed = dev.wait("people.json", soon, |e| e["kind"] == "changed");
    assert_eq!(changed["path"], ".stackforge/people.json");
    dev.wait("the reload", soon, |e| e["kind"] == "reloaded");

    // A migration edited after it was applied: refused, and the app goes on.
    let migration = project.join("migrations/20261217100000_notes.sql");
    let sql = std::fs::read_to_string(&migration).unwrap();
    std::fs::write(&migration, format!("{sql}\n-- edited\n")).unwrap();
    let refused = dev.wait("the refusal", soon, |e| e["kind"] == "error");
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .contains("changed after it was applied"),
        "{refused}"
    );
    let listed = http(&url, "GET", "/api/notes.list?input=%7B%7D", None);
    assert_eq!(listed["result"][0]["title"], "From Claude", "{listed}");
    dev.stop();

    // Nobody to ask any more.
    let (code, events) = stackforge(&project, &["jobs"]);
    assert_eq!(code, 1);
    assert!(events.iter().any(|e| e["code"] == "SF0020"), "{events:#?}");
}
