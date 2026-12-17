//! `stackforge serve` with the real binary: Notes and Administration built from their folders
//! and served as one Organization. The first admin signs in with the code the terminal shows,
//! opens Administration and invites a member; a second start keeps the members.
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
    fn start(dir: &Path) -> Self {
        let catalog = repo().join("catalog");
        let mut child = Command::new(BIN)
            .arg("serve")
            .arg(catalog.join("notes"))
            .arg(catalog.join("admin"))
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

#[test]
fn serve_runs_an_organization_whose_first_admin_signs_in_and_invites() {
    let work = tempfile::tempdir().unwrap();
    let dir = work.path();
    let _pinned = std::fs::copy(repo().join(".prototools"), dir.join(".prototools")).is_ok();
    let mut server = Server::start(dir);
    let ready = server.wait(Duration::from_secs(240), |e| e["event"] == "ready");
    let port = ready["url"]
        .as_str()
        .unwrap()
        .rsplit(':')
        .next()
        .unwrap()
        .to_owned();
    let admin_url = ready["apps"]["admin"].as_str().unwrap().to_owned();
    assert!(admin_url.starts_with("http://admin.localhost:"), "{ready}");
    let sign_in = ready["sign_in"].as_str().unwrap().to_owned();
    let camille = ready["admin"].clone();

    // No session: Administration sends the browser to sign in.
    let first = request(&port, &admin_url, "GET", "", FORM, "");
    assert_eq!(first.status, 303, "{}", first.body);
    assert!(first.header("location").unwrap().starts_with(&sign_in));

    // The code is mailed, and the terminal shows the mail.
    let asked = request(
        &port,
        &format!("{sign_in}/code"),
        "POST",
        "",
        FORM,
        "email=camille%40acme.test&app=admin&return=%2F",
    );
    assert_eq!(asked.status, 200, "{}", asked.body);
    let mail = server.wait(Duration::from_secs(20), |e| e["kind"] == "mail");
    assert_eq!(mail["to"], "camille@acme.test");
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
        &port,
        &format!("{sign_in}/verify"),
        "POST",
        "",
        FORM,
        &format!("email=camille%40acme.test&code={code}&app=admin&return=%2F"),
    );
    assert_eq!(verified.status, 303, "{}", verified.body);
    let back = request(
        &port,
        verified.header("location").unwrap(),
        "GET",
        "",
        FORM,
        "",
    );
    assert_eq!(back.status, 303, "{}", back.body);
    let cookie = format!(
        "__Host-sf_session={}",
        back.cookie("__Host-sf_session").unwrap()
    );

    // She is an admin: she invites a member, and the invitation is mailed too.
    let invited = request(
        &port,
        &format!("{admin_url}api/people.invite"),
        "POST",
        &cookie,
        "application/json",
        &json!({ "email": "jules@acme.test", "teams": [] }).to_string(),
    );
    let answer: Value = serde_json::from_str(&invited.body).unwrap();
    assert_eq!(answer["ok"], true, "{answer}");
    let invitation = server.wait(Duration::from_secs(20), |e| {
        e["kind"] == "mail" && e["to"] == "jules@acme.test"
    });
    assert!(
        invitation["text"]
            .as_str()
            .unwrap()
            .contains("/invite?token="),
        "{invitation}"
    );
    server.stop();

    // A second start keeps the members: Camille is still the only admin, Jules still invited.
    let mut again = Server::start(dir);
    let ready = again.wait(Duration::from_secs(240), |e| e["event"] == "ready");
    assert_eq!(ready["admin"], camille);
    let store = rusqlite::Connection::open(dir.join(".stackforge/serve/members.sqlite")).unwrap();
    let people: i64 = store
        .query_row("SELECT count(*) FROM person", [], |r| r.get(0))
        .unwrap();
    assert_eq!(people, 1);
    again.stop();
}
