//! The Tasks catalog app end to end with the real binary: `build` it in place (catalog/tasks),
//! then `dev` it in the Local Runtime and go through a team's work over HTTP and MCP: a team,
//! issues with keys, a block, a saved view, the Today page, a new team key and the inbox.
//!
//! It needs Bun, as the CI has: it never skips.

#![cfg(test)]

mod common;

use std::time::Duration;

use common::{DevProcess, end, http, mcp, repo, stackforge};
use serde_json::{Value, json};

/// The query string of a query: its input as JSON, percent-encoded.
fn input(value: &Value) -> String {
    let text = value.to_string();
    let mut out = String::from("?input=");
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// A page open on the issue lists: joins their channel, files an issue and waits to hear of it.
const LIVE_PAGE: &str = r#"
const [url, teamId] = process.argv.slice(-2);
const socket = new WebSocket(url.replace("http", "ws") + "/_sf/realtime", { headers: { origin: url } });
const over = (code, why) => { console.log(why); process.exit(code); };
setTimeout(() => over(1, "nothing came"), 10_000);
socket.onopen = () => socket.send(JSON.stringify({ t: "join", ch: "issues" }));
socket.onmessage = async ({ data }) => {
  const frame = JSON.parse(data);
  if (frame.t === "joined")
    await fetch(url + "/api/issues.create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ teamId, title: "Seen live" }),
    });
  else over(frame.event === "changed" ? 0 : 1, data);
};
"#;

#[test]
fn build_and_dev_the_tasks_app() {
    let project = repo().join("catalog/tasks");
    // Each run starts from empty dev data: the keys below are the first ones of the team.
    let _gone = std::fs::remove_dir_all(project.join(".stackforge/dev"));

    let (code, events) = stackforge(&project, &["build"]);
    assert_eq!(code, 0, "build: {events:#?}");
    let sfb = end(&events)["bundle"].as_str().unwrap().to_owned();
    let files = sf_bundle::read_sfb(std::path::Path::new(&sfb)).unwrap();
    let manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    let jobs = manifest["jobs"].to_string();
    for job in [
        "roll-cycles",
        "snapshot-cycles",
        "watch-slas",
        "tidy-issues",
        "file-recurring",
    ] {
        assert!(jobs.contains(job), "{job}: {jobs}");
    }
    assert_eq!(
        manifest["resources"]["realtime"]["issues"]["access"], "read",
        "the channels of app.ts are in the manifest"
    );

    let mut dev = DevProcess::start(&project);
    let url = dev.ready_url(Duration::from_secs(120));
    let post = |op: &str, body: Value| {
        let answer = http(&url, "POST", &format!("/api/{op}"), Some(&body.to_string()));
        assert_eq!(answer["ok"], true, "{op}: {answer}");
        answer["result"].clone()
    };
    let get = |op: &str, body: Value| {
        let answer = http(&url, "GET", &format!("/api/{op}{}", input(&body)), None);
        assert_eq!(answer["ok"], true, "{op}: {answer}");
        answer["result"].clone()
    };

    let team = post(
        "teams.create",
        json!({ "key": "OPS", "name": "Operations" }),
    );
    let team_id = team["id"].as_str().unwrap().to_owned();
    let printer = post(
        "issues.create",
        json!({ "teamId": team_id, "title": "Printer jams", "priority": 1, "dueDate": "2030-01-10" }),
    );
    assert_eq!(printer["key"], "OPS-1", "{printer}");
    let toner = post(
        "issues.create",
        json!({ "teamId": team_id, "title": "Order toner" }),
    );
    assert_eq!(toner["key"], "OPS-2", "{toner}");
    post(
        "issues.relate",
        json!({ "issue": "OPS-2", "kind": "blocks", "other": "OPS-1" }),
    );
    let me = printer["creatorId"].as_str().unwrap().to_owned();
    post(
        "issues.bulkUpdate",
        json!({ "issues": ["OPS-1", "OPS-2"], "family": "unstarted", "assigneeId": me }),
    );

    let urgent = get(
        "issues.list",
        json!({ "priorities": [1], "families": ["unstarted"] }),
    );
    assert_eq!(urgent.as_array().unwrap().len(), 1, "{urgent}");
    let view = post(
        "views.save",
        json!({ "name": "Mine", "filter": { "assigneeIds": ["me"] }, "display": { "groupBy": "priority" } }),
    );
    let mine = get(
        "issues.list",
        json!({ "viewId": view["id"], "orderBy": "priority" }),
    );
    assert_eq!(mine[0]["key"], "OPS-1", "{mine}");
    assert_eq!(mine.as_array().unwrap().len(), 2, "{mine}");

    let today = get("issues.today", json!({}));
    assert_eq!(today["mine"][0]["key"], "OPS-1", "{today}");
    assert_eq!(today["mine"][0]["blockedBy"], json!(["OPS-2"]), "{today}");

    // A new team key: the issues follow it, the old keys still open them.
    post("teams.update", json!({ "teamId": team_id, "key": "DEP" }));
    // A queued handler does it, right after the action.
    let mut moved = Value::Null;
    for _ in 0..50 {
        moved = get("issues.get", json!({ "issue": "OPS-1" }));
        if moved["issue"]["key"] == "DEP-1" {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert_eq!(moved["issue"]["key"], "DEP-1", "{moved}");
    let next = post(
        "issues.create",
        json!({ "teamId": team_id, "title": "Gate 2" }),
    );
    assert_eq!(next["key"], "DEP-3", "{next}");

    let inbox = get("inbox.list", json!({}));
    assert!(inbox["unread"].is_number(), "{inbox}");

    // MCP: an assistant files and finds issues.
    let tools = mcp(&url, "tools/list", "{}", None);
    let names = tools["result"]["tools"].to_string();
    for tool in ["issues_create", "issues_list", "issues_today", "views_save"] {
        assert!(names.contains(tool), "{tool}: {tools}");
    }
    let called = mcp(
        &url,
        "tools/call",
        &json!({ "name": "issues_create", "arguments": { "teamId": team_id, "title": "From Claude" } })
            .to_string(),
        Some("issues_create"),
    );
    assert_eq!(
        called["result"]["structuredContent"]["key"], "DEP-4",
        "{called}"
    );

    let page = std::process::Command::new("bun")
        .args(["-e", LIVE_PAGE, "--", &url, &team_id])
        .output()
        .unwrap();
    let heard = String::from_utf8_lossy(&page.stdout);
    assert!(
        page.status.success(),
        "{heard}{}",
        String::from_utf8_lossy(&page.stderr)
    );
    dev.stop();
}
