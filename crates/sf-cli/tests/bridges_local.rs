//! Bridges with the real binary, between apps built from their folders and served as one
//! Organization. Notes turns a note into an issue of Tasks through the bridge `file-issue`: the
//! local server checks the two hashes, then runs Tasks' action as the person who asked. Stock
//! hears of an order placed in Orders, and tells Orders it is ready with nobody behind.
//!
//! It needs Bun, as the CI has: it never skips.

#![cfg(test)]
#![cfg(unix)]

#[expect(
    dead_code,
    reason = "this test uses the binary and the repository only"
)]
mod common;

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::TcpStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use common::{BIN, repo};
use serde_json::{Value, json};

struct Server {
    child: Child,
    lines: Receiver<String>,
}

impl Server {
    fn start(dir: &Path, apps: [&str; 2]) -> Self {
        let mut child = Command::new(BIN)
            .arg("serve")
            .args(apps.map(|app| repo().join(app)))
            .args([
                "--admin",
                "camille@acme.test",
                "--name",
                "Acme",
                "--port",
                "0",
                "--json",
            ])
            .current_dir(dir)
            .env("STACKFORGE_PACKAGES", repo().join("packages"))
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        Self { child, lines: rx }
    }

    /// The next event of the terminal that `wanted` accepts.
    fn wait(&mut self, within: Duration, wanted: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + within;
        let mut seen = Vec::new();
        while Instant::now() < deadline {
            let Ok(line) = self.lines.recv_timeout(Duration::from_millis(500)) else {
                assert!(
                    self.child.try_wait().unwrap().is_none(),
                    "serve stopped: {seen:#?}"
                );
                continue;
            };
            let event: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
            if wanted(&event) {
                return event;
            }
            seen.push(line);
        }
        panic!("not seen in time: {seen:#?}");
    }

    fn stop(mut self) {
        let _sent = Command::new("kill")
            .args(["-INT", &self.child.id().to_string()])
            .status();
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline {
            if let Ok(Some(status)) = self.child.try_wait() {
                assert!(status.success(), "serve exits 0 on Ctrl+C, got {status}");
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _killed = self.child.kill();
        panic!("serve did not stop on Ctrl+C");
    }
}

struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

impl Reply {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn cookie(&self, name: &str) -> Option<String> {
        self.headers
            .iter()
            .filter(|(n, _)| n.eq_ignore_ascii_case("set-cookie"))
            .filter_map(|(_, v)| v.split(';').next()?.split_once('='))
            .find(|(n, _)| *n == name)
            .map(|(_, v)| v.to_owned())
    }
}

/// One HTTP/1.0 request to the front door at `port`, for the address `url`.
fn request(port: &str, url: &str, method: &str, cookie: &str, kind: &str, body: &str) -> Reply {
    let rest = url.trim_start_matches("http://");
    let (host, path) = rest.split_once('/').unwrap();
    let mut stream = TcpStream::connect(format!("127.0.0.1:{port}")).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(60)))
        .unwrap();
    write!(
        stream,
        "{method} /{path} HTTP/1.0\r\nHost: {host}\r\nCookie: {cookie}\r\nContent-Type: {kind}\r\nAccept: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    let _read = stream.read_to_string(&mut response);
    let (head, rest) = response.split_once("\r\n\r\n").unwrap();
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(|l| l.get(9..12))
        .and_then(|s| s.parse().ok())
        .unwrap();
    let headers = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(n, v)| (n.trim().to_owned(), v.trim().to_owned()))
        .collect();
    Reply {
        status,
        headers,
        body: rest.to_owned(),
    }
}

const FORM: &str = "application/x-www-form-urlencoded";
const JSON: &str = "application/json";

/// Signs Camille in to `app` with the code the terminal shows; returns her session cookie.
fn sign_in(server: &mut Server, port: &str, sign_in: &str, app: &str) -> String {
    let asked = request(
        port,
        &format!("{sign_in}/code"),
        "POST",
        "",
        FORM,
        &format!("email=camille%40acme.test&app={app}&return=%2F"),
    );
    assert_eq!(asked.status, 200, "{}", asked.body);
    let mail = server.wait(Duration::from_secs(20), |e| e["kind"] == "mail");
    let code: String = mail["text"]
        .as_str()
        .unwrap()
        .split("Your sign-in code: ")
        .nth(1)
        .unwrap()
        .chars()
        .take(6)
        .collect();
    let verified = request(
        port,
        &format!("{sign_in}/verify"),
        "POST",
        "",
        FORM,
        &format!("email=camille%40acme.test&code={code}&app={app}&return=%2F"),
    );
    assert_eq!(verified.status, 303, "{}", verified.body);
    let back = request(
        port,
        verified.header("location").unwrap(),
        "GET",
        "",
        FORM,
        "",
    );
    assert_eq!(back.status, 303, "{}", back.body);
    format!(
        "__Host-sf_session={}",
        back.cookie("__Host-sf_session").unwrap()
    )
}

/// Runs an operation of an app as the session's person; returns `{ ok, result | error }`.
fn run(port: &str, app_url: &str, cookie: &str, op: &str, input: &Value) -> Value {
    let reply = request(
        port,
        &format!("{app_url}api/{op}"),
        "POST",
        cookie,
        JSON,
        &input.to_string(),
    );
    serde_json::from_str(&reply.body).unwrap_or_else(|_| json!({ "raw": reply.body }))
}

#[test]
fn notes_files_an_issue_in_tasks_through_the_bridge() {
    let work = tempfile::tempdir().unwrap();
    let dir = work.path();
    let _pinned = std::fs::copy(repo().join(".prototools"), dir.join(".prototools")).is_ok();
    let mut server = Server::start(dir, ["catalog/notes", "catalog/tasks"]);
    let ready = server.wait(Duration::from_secs(300), |e| e["event"] == "ready");
    let port = ready["url"]
        .as_str()
        .unwrap()
        .rsplit(':')
        .next()
        .unwrap()
        .to_owned();
    let notes_url = ready["apps"]["notes"].as_str().unwrap().to_owned();
    let tasks_url = ready["apps"]["tasks"].as_str().unwrap().to_owned();
    let sign_in_url = ready["sign_in"].as_str().unwrap().to_owned();
    let in_tasks = sign_in(&mut server, &port, &sign_in_url, "tasks");
    let in_notes = sign_in(&mut server, &port, &sign_in_url, "notes");

    // Before Tasks has the team, Tasks' own refusal comes back through the bridge.
    let note = run(
        &port,
        &notes_url,
        &in_notes,
        "notes.create",
        &json!({ "title": "Reorder labels", "body": "Two rolls left." }),
    );
    assert_eq!(note["ok"], true, "{note}");
    let note_id = note["result"]["id"].as_str().unwrap().to_owned();
    let early = run(
        &port,
        &notes_url,
        &in_notes,
        "notes.toTask",
        &json!({ "noteId": note_id, "team": "OPS" }),
    );
    assert_eq!(early["ok"], false, "{early}");
    assert_eq!(early["error"]["code"], "NOT_FOUND", "{early}");

    let team = run(
        &port,
        &tasks_url,
        &in_tasks,
        "teams.create",
        &json!({ "key": "OPS", "name": "Operations" }),
    );
    assert_eq!(team["ok"], true, "{team}");
    let sent = run(
        &port,
        &notes_url,
        &in_notes,
        "notes.toTask",
        &json!({ "noteId": note_id, "team": "OPS" }),
    );
    assert_eq!(sent["ok"], true, "{sent}");
    assert_eq!(sent["result"]["key"], "OPS-1", "{sent}");

    // The issue is in Tasks, filed by Camille herself, with a link back to the note.
    let issue = run(
        &port,
        &tasks_url,
        &in_tasks,
        "issues.get",
        &json!({ "issue": "OPS-1" }),
    );
    assert_eq!(issue["ok"], true, "{issue}");
    assert_eq!(
        issue["result"]["issue"]["title"], "Reorder labels",
        "{issue}"
    );
    assert_eq!(
        issue["result"]["issue"]["source"]["label"], "Notes",
        "{issue}"
    );
    assert_eq!(
        issue["result"]["issue"]["source"]["ref"],
        note_id.as_str(),
        "{issue}"
    );
    assert_eq!(
        issue["result"]["issue"]["creatorId"], ready["admin"],
        "{issue} {ready}"
    );
    server.stop();
}

#[test]
fn stock_reserves_an_order_and_tells_orders_by_itself() {
    let work = tempfile::tempdir().unwrap();
    let dir = work.path();
    let _pinned = std::fs::copy(repo().join(".prototools"), dir.join(".prototools")).is_ok();
    let mut server = Server::start(dir, ["examples/orders", "examples/stock"]);
    let ready = server.wait(Duration::from_secs(300), |e| e["event"] == "ready");
    let port = ready["url"]
        .as_str()
        .unwrap()
        .rsplit(':')
        .next()
        .unwrap()
        .to_owned();
    let orders_url = ready["apps"]["orders"].as_str().unwrap().to_owned();
    let sign_in_url = ready["sign_in"].as_str().unwrap().to_owned();
    let camille = sign_in(&mut server, &port, &sign_in_url, "orders");
    let call = |op: &str, input: Value| run(&port, &orders_url, &camille, op, &input);

    let placed = call(
        "orders.place",
        json!({ "item": "Blue pens", "quantity": 12 }),
    );
    assert_eq!(placed["ok"], true, "{placed}");
    let id = &placed["result"]["id"];
    let deadline = Instant::now() + Duration::from_secs(60);
    let order = loop {
        let list = call("orders.list", json!({}));
        let order = list["result"]
            .as_array()
            .and_then(|orders| orders.iter().find(|o| o["id"] == *id))
            .cloned()
            .unwrap_or_default();
        if order["readyBy"].is_string() {
            break order;
        }
        assert!(Instant::now() < deadline, "never ready: {list}");
        std::thread::sleep(Duration::from_millis(200));
    };
    // Not Camille, who placed it: the app that did it.
    assert_eq!(order["readyBy"], "local.stock", "{order}");
    server.stop();
}
