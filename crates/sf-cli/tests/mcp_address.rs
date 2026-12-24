//! The Organization's one MCP address with the real catalog apps (P2-16): Notes and Tasks are
//! built with the real binary and served by one server with members. Through
//! `mcp.<domain>/mcp`, a member of the team that may use Tasks lists the tools of both apps;
//! another member lists those of Notes only, and cannot call a tool of Tasks. A note written
//! through the address is the member's, and the call is in the audit log of Notes.
//!
//! The browser part of the authorization (sign-in, consent) is tested in sf-serve
//! (`tests/mcp.rs`); here the grants are made in the store as the consent screen makes them.
//! It needs Bun, as the CI has: it never skips.

#![cfg(test)]
#![cfg(unix)]

#[expect(
    dead_code,
    reason = "this test uses the binary and the repository only"
)]
mod common;

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use common::{end, repo, stackforge};
use serde_json::{Value, json};
use sf_core::access::{Assurance, Grant, Method, Subject};
use sf_members::Consent;
use sf_serve::McpTools;
use sf_serve::serve::{AppConfig, ServeConfig, quick_policy, serve};
use sf_serve::sign_in::SignInConfig;
use sha2::{Digest, Sha256};

const VERIFIER: &str = "the-verifier-of-the-mcp-address-e2e-test-0123456789";

/// Builds a catalog app with the real binary and unpacks its bundle into `into`.
/// The two tests build into the same `catalog/<app>/.stackforge`: one build at a time.
static BUILDS: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn build(app: &str, into: &Path) {
    let _one = BUILDS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let (code, events) = stackforge(&repo().join("catalog").join(app), &["build"]);
    assert_eq!(code, 0, "build {app}: {events:#?}");
    let sfb = end(&events)["bundle"].as_str().unwrap().to_owned();
    for (path, bytes) in sf_bundle::read_sfb(Path::new(&sfb)).unwrap() {
        let target = into.join(&path);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(target, bytes).unwrap();
    }
}

/// One MCP request (revision 2026-07-28) to the address, with a bearer token.
fn mcp(url: &str, host: &str, token: &str, method: &str, params: &Value) -> Value {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string();
    let mut stream = TcpStream::connect(url.trim_start_matches("http://")).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(60)))
        .unwrap();
    write!(
        stream,
        "POST /mcp HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nMCP-Protocol-Version: 2026-07-28\r\nMcp-Method: {method}\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    let _read = stream.read_to_string(&mut response);
    let (head, rest) = response.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("HTTP/1.1 200"), "{head}\n{rest}");
    serde_json::from_str(rest).unwrap_or_else(|_| panic!("not JSON: {head}\n{rest}"))
}

/// The `result` of a JSON-RPC answer.
fn result(answer: Value) -> Value {
    answer["result"].clone()
}

fn names(listed: &Value) -> Vec<String> {
    listed["result"]["tools"]
        .as_array()
        .unwrap_or_else(|| panic!("{listed}"))
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_owned())
        .collect()
}

/// Ada (team Operations, may use Tasks) and Carol (Notes only), each with a client connected
/// to the address of a server that runs the real Notes and Tasks.
struct Fixture {
    work: tempfile::TempDir,
    server: sf_serve::serve::ServeHandle,
    url: String,
    host: String,
    ada: String,
    carol: String,
    ada_token: String,
    carol_token: String,
}

fn start(mcp_tools: McpTools) -> Fixture {
    let work = tempfile::tempdir().unwrap();
    let root = work.path();
    for app in ["notes", "tasks"] {
        build(app, &root.join("bundles").join(app));
    }
    let _pinned = std::fs::copy(repo().join(".prototools"), root.join(".prototools")).is_ok();
    let apps = ["notes", "tasks"]
        .iter()
        .map(|name| AppConfig {
            name: (*name).to_owned(),
            bundle_dir: root.join("bundles").join(name),
            secrets: BTreeMap::new(),
            always_on: false,
        })
        .collect();
    let server = serve(
        ServeConfig {
            server: None,
            apps,
            state_dir: root.join("state"),
            listen: "127.0.0.1:0".parse().unwrap(),
            base_domain: Some("acme.localhost".into()),
            js_runtime: PathBuf::from("bun"),
            policy: quick_policy(None),
            trust: None,
            install: None,
            sign_in: Some(SignInConfig {
                scheme: "http".into(),
                org_name: "Acme".into(),
                mcp_tools,
                ..SignInConfig::default()
            }),
        },
        |_| {},
    )
    .expect("the server starts (is Bun on the PATH?)");
    let url = server.url().to_owned();
    let port = url.rsplit(':').next().unwrap().to_owned();
    let host = format!("mcp.acme.localhost:{port}");
    let resource = format!("http://{host}/mcp");
    let org = server.org().unwrap();

    // Ada is in Operations, the only team Tasks lets in; Carol is not.
    let members = org.members();
    members.put_team("ops", "Operations").unwrap();
    let ada = members
        .add_person("ada@acme.test", Some("Ada"), false, 0)
        .unwrap();
    let carol = members
        .add_person("carol@acme.test", Some("Carol"), false, 0)
        .unwrap();
    members.add_to_team("ops", &ada).unwrap();
    members
        .set_app_grant("tasks", &Subject::Everyone, &Grant::None)
        .unwrap();
    members
        .set_app_grant(
            "tasks",
            &Subject::Team("ops".into()),
            &Grant::Profile("member".into()),
        )
        .unwrap();

    // Each connects a client, as the consent screen would let them.
    let client = members
        .register_client(
            &json!({ "client_name": "Claude", "redirect_uris": ["http://localhost:4000/cb"] }),
            0,
        )
        .unwrap()
        .unwrap();
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(Sha256::digest(VERIFIER.as_bytes()));
    let now = i64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs(),
    )
    .unwrap();
    let token_of = |person: &str| {
        let code = members
            .authorization_code(
                &Consent {
                    client: &client.id,
                    person,
                    redirect_uri: "http://localhost:4000/cb",
                    challenge: &challenge,
                    resource: &resource,
                    scope: "mcp",
                    assurance: Assurance {
                        method: Method::EmailCode,
                        at: now,
                    },
                },
                now,
            )
            .unwrap();
        members
            .redeem_code(
                &code,
                &client.id,
                "http://localhost:4000/cb",
                VERIFIER,
                Some(&resource),
                now,
            )
            .unwrap()
            .access_token
    };
    let ada_token = token_of(&ada);
    let carol_token = token_of(&carol);
    drop(members);
    Fixture {
        work,
        server,
        url,
        host,
        ada,
        carol,
        ada_token,
        carol_token,
    }
}

/// The audit lines `mcp.call` of an app, once the server has stopped.
fn audit(root: &Path, app: &str) -> Vec<Value> {
    let db = rusqlite::Connection::open(root.join(format!("state/apps/{app}/data/host.sqlite")))
        .unwrap();
    let mut statement = db.prepare("SELECT event FROM audit ORDER BY seq").unwrap();
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|t| serde_json::from_str::<Value>(&t.unwrap()).unwrap())
        .filter(|e| e["op"] == "mcp.call")
        .collect()
}

#[test]
fn one_mcp_address_for_notes_and_tasks_with_each_members_rights() {
    let Fixture {
        work,
        server,
        url,
        host,
        ada,
        carol,
        ada_token,
        carol_token,
    } = start(McpTools::Classic);
    let root = work.path();

    // One address: Ada lists the tools of Notes and of Tasks, Carol those of Notes only.
    let ada_tools = names(&mcp(&url, &host, &ada_token, "tools/list", &json!({})));
    assert!(
        ada_tools.contains(&"notes_notes_create".to_owned()),
        "{ada_tools:?}"
    );
    assert!(
        ada_tools.contains(&"tasks_issues_create".to_owned()),
        "{ada_tools:?}"
    );
    assert!(
        ada_tools
            .iter()
            .all(|t| t.starts_with("notes_") || t.starts_with("tasks_"))
    );
    let carol_tools = names(&mcp(&url, &host, &carol_token, "tools/list", &json!({})));
    assert!(
        carol_tools.contains(&"notes_notes_create".to_owned()),
        "{carol_tools:?}"
    );
    assert!(
        carol_tools.iter().all(|t| t.starts_with("notes_")),
        "{carol_tools:?}"
    );
    let refused = mcp(
        &url,
        &host,
        &carol_token,
        "tools/call",
        &json!({ "name": "tasks_teams_create", "arguments": { "key": "OPS", "name": "Operations" } }),
    );
    assert_eq!(refused["error"]["code"], -32602, "{refused}");

    // A note written through the address is Ada's.
    let created = mcp(
        &url,
        &host,
        &ada_token,
        "tools/call",
        &json!({ "name": "notes_notes_create", "arguments": { "title": "From Claude", "body": "Hello" } }),
    );
    assert_ne!(created["result"]["isError"], true, "{created}");
    let note = &created["result"]["structuredContent"];
    assert_eq!(note["title"], "From Claude", "{created}");
    let text = note.to_string();
    assert!(text.contains(&ada), "the note is Ada's: {text}");

    // Both calls of Tasks and Notes are in the audit logs, with the member.
    drop(server);
    let notes = audit(root, "notes");
    assert_eq!(notes.len(), 1, "{notes:#?}");
    assert_eq!(notes[0]["actor"]["id"], ada.as_str());
    assert_eq!(notes[0]["resource"], "notes_create");
    assert_eq!(notes[0]["decision"], "allow");
    let tasks = audit(root, "tasks");
    assert_eq!(tasks.len(), 1, "{tasks:#?}");
    assert_eq!(tasks[0]["actor"]["id"], carol.as_str());
    assert_eq!(tasks[0]["decision"], "deny");
    assert_eq!(tasks[0]["reason"], "no_access");
}

/// One `search` or `execute` call; what the script returned, or its error.
fn script(f: &Fixture, token: &str, tool: &str, code: &str) -> Value {
    let answer = mcp(
        &f.url,
        &f.host,
        token,
        "tools/call",
        &json!({ "name": tool, "arguments": { "code": code } }),
    );
    let text = answer["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or_else(|| panic!("{answer}"));
    let body: Value = serde_json::from_str(text).unwrap_or_else(|_| panic!("{text}"));
    if answer["result"]["isError"] == true {
        return json!({ "error": body["error"] });
    }
    body["result"].clone()
}

#[test]
fn code_mode_on_the_same_address_with_each_members_rights() {
    let f = start(McpTools::Code);

    // Code mode's two tools, and the tools of the views once an app the member may open has some
    // (Tasks has two): never one tool per operation.
    let tools = names(&mcp(
        &f.url,
        &f.host,
        &f.ada_token,
        "tools/list",
        &json!({}),
    ));
    assert_eq!(
        tools,
        [
            "search",
            "execute",
            "forgeron_show",
            "forgeron_open",
            "forgeron_view_source",
            "forgeron_call"
        ]
    );
    let carol = names(&mcp(
        &f.url,
        &f.host,
        &f.carol_token,
        "tools/list",
        &json!({}),
    ));
    assert_eq!(
        carol,
        ["search", "execute"],
        "Carol opens no app with views"
    );

    // The views: named in the instructions, a card shown, a panel opened, the sealed file given,
    // and a view's call run as the member.
    let init = result(mcp(
        &f.url,
        &f.host,
        &f.ada_token,
        "initialize",
        &json!({ "protocolVersion": "2025-11-25" }),
    ));
    let said = init["instructions"].as_str().unwrap();
    assert!(said.contains("tasks / issue-card (card)"), "{said}");
    assert!(said.contains("tasks / my-day (panel)"), "{said}");
    let loader = result(mcp(
        &f.url,
        &f.host,
        &f.ada_token,
        "resources/read",
        &json!({ "uri": "ui://forgeron/card" }),
    ));
    assert!(
        loader["contents"][0]["text"]
            .as_str()
            .unwrap()
            .contains("forgeron_view_source")
    );
    let call = |tool: &str, args: Value| {
        result(mcp(
            &f.url,
            &f.host,
            &f.ada_token,
            "tools/call",
            &json!({ "name": tool, "arguments": args }),
        ))
    };
    let shown = call(
        "forgeron_show",
        json!({ "app": "tasks", "view": "issue-card", "params": { "key": "OPS-1" } }),
    );
    assert_eq!(
        shown["structuredContent"],
        json!({ "app": "tasks", "view": "issue-card", "params": { "key": "OPS-1" } })
    );
    assert_eq!(
        call("forgeron_show", json!({ "app": "tasks", "view": "my-day" }))["isError"],
        true,
        "a panel is opened, not shown"
    );
    assert!(
        call("forgeron_open", json!({ "app": "tasks", "view": "my-day" }))
            .get("isError")
            .is_none()
    );
    let source = call(
        "forgeron_view_source",
        json!({ "app": "tasks", "view": "issue-card" }),
    );
    assert!(
        source["structuredContent"]["html"]
            .as_str()
            .unwrap()
            .starts_with("<!doctype html>")
    );
    let teams = call(
        "forgeron_call",
        json!({ "app": "tasks", "operation": "teams.list", "input": {} }),
    );
    assert!(teams.get("isError").is_none(), "{teams}");
    // Carol may not open Tasks: nothing of it reaches her, views included.
    let denied = result(mcp(
        &f.url,
        &f.host,
        &f.carol_token,
        "tools/call",
        &json!({ "name": "forgeron_show", "arguments": { "app": "tasks", "view": "issue-card" } }),
    ));
    assert_eq!(denied["isError"], true, "{denied}");

    // Each member's catalog holds only the apps they may open.
    let apps = |token: &str| {
        script(
            &f,
            token,
            "search",
            "async () => catalog.apps.map((a) => a.app)",
        )
    };
    assert_eq!(apps(&f.ada_token), json!(["notes", "tasks"]));
    assert_eq!(apps(&f.carol_token), json!(["notes"]));
    let found = script(
        &f,
        &f.ada_token,
        "search",
        r#"async () => catalog.find("create a note", 3).map((o) => o.call)"#,
    );
    assert!(
        found.as_array().unwrap().contains(&json!("notes.create")),
        "{found}"
    );
    let described = script(
        &f,
        &f.ada_token,
        "search",
        r#"async () => catalog.describe("notes.create").signature"#,
    );
    assert!(
        described.as_str().unwrap().contains("title: string"),
        "{described}"
    );

    // A write is a preview: nothing reaches Notes.
    let preview = script(
        &f,
        &f.ada_token,
        "execute",
        r#"async () => apps.notes.create({ title: "Teams", body: "" })"#,
    );
    assert_eq!(preview["preview"], true, "{preview}");
    assert_eq!(preview["call"], "notes.create");

    // One script across two apps: a team in Tasks (Operations runs Tasks), then a note about it,
    // both as Ada.
    f.server
        .org()
        .unwrap()
        .members()
        .set_app_grant(
            "tasks",
            &Subject::Team("ops".into()),
            &Grant::Profile("admin".into()),
        )
        .unwrap();
    let done = script(
        &f,
        &f.ada_token,
        "execute",
        r#"async () => {
          await apps.apply.tasks.teams.create({ key: "OPS", name: "Operations" });
          const teams = await apps.tasks.teams.list({});
          const list = Array.isArray(teams) ? teams : teams.items ?? teams.teams;
          const note = await apps.apply.notes.create({ title: "Teams", body: list.map((t) => t.key).join(", ") });
          return { body: note.body, author: note.authorId };
        }"#,
    );
    assert_eq!(done["body"], "OPS", "{done}");
    assert_eq!(done["author"], f.ada.as_str(), "the note is Ada's: {done}");

    // Carol cannot reach Tasks from a script either: the call is not in her catalog.
    let refused = script(
        &f,
        &f.carol_token,
        "execute",
        "async () => apps.tasks.teams.list({})",
    );
    assert!(
        refused["error"]
            .as_str()
            .unwrap_or("")
            .contains("Unknown call apps.tasks.teams.list"),
        "{refused}"
    );

    // The calls that reached the apps are in their audit logs, as Ada's.
    let Fixture {
        work, server, ada, ..
    } = f;
    drop(server);
    let notes = audit(work.path(), "notes");
    assert_eq!(notes.len(), 1, "{notes:#?}");
    assert_eq!(notes[0]["actor"]["id"], ada.as_str());
    assert_eq!(notes[0]["resource"], "notes_create");
    let tasks = audit(work.path(), "tasks");
    // The two calls of the script, and the view's call (`teams.list`): all Ada's, all allowed.
    assert_eq!(tasks.len(), 3, "{tasks:#?}");
    assert!(
        tasks
            .iter()
            .all(|e| e["actor"]["id"] == ada.as_str() && e["decision"] == "allow")
    );
}
