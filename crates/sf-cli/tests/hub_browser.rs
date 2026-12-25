//! The hub in a real browser: `stackforge serve` runs Hub, Notes and Tasks, and Chromium (driven
//! by `browser/hub.ts`, playwright-core) signs in with the mailed code, finds the apps with
//! their icons on the hub, opens Tasks, uses the shared bar's launcher to come back, and sees
//! its own session and the MCP address on the account pages.
//!
//! It needs Bun and a Chrome or Chromium: `STACKFORGE_CHROME`, else `google-chrome`, `chromium`
//! or `chromium-browser` on the PATH. The CI runners have Chrome; on a computer without one the
//! test says so and passes, but under CI (`CI` set) a missing browser fails it.

#![cfg(test)]
#![cfg(unix)]

#[expect(
    dead_code,
    reason = "this test uses the binary and the repository only"
)]
mod common;

use std::io::{BufRead as _, BufReader};
use std::path::{Path, PathBuf};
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
    fn start(dir: &Path, state: &Path) -> Self {
        let catalog = repo().join("catalog");
        let mut child = Command::new(BIN)
            .arg("serve")
            .arg(catalog.join("hub"))
            .arg(catalog.join("notes"))
            .arg(catalog.join("tasks"))
            .args([
                "--admin",
                "camille@acme.test",
                "--name",
                "Acme",
                "--port",
                "0",
                "--json",
                "--state",
            ])
            .arg(state)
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

    fn ready(&mut self, within: Duration) -> Value {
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
            if event["event"] == "ready" {
                return event;
            }
            seen.push(line);
        }
        panic!("serve not ready in time: {seen:#?}");
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _killed = self.child.kill();
        let _waited = self.child.wait();
    }
}

/// The browser to drive, if this computer has one.
fn chrome() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("STACKFORGE_CHROME") {
        return Some(PathBuf::from(path));
    }
    let path = std::env::var_os("PATH")?;
    ["google-chrome", "chromium", "chromium-browser"]
        .iter()
        .flat_map(|name| std::env::split_paths(&path).map(move |dir| dir.join(name)))
        .find(|candidate| candidate.is_file())
}

#[test]
fn a_member_finds_the_apps_on_the_hub_in_a_browser() {
    let Some(chrome) = chrome() else {
        assert!(
            std::env::var_os("CI").is_none(),
            "no Chrome or Chromium: set STACKFORGE_CHROME"
        );
        eprintln!("hub_browser: no Chrome or Chromium on this computer, not run");
        return;
    };
    let work = tempfile::tempdir().unwrap();
    let dir = work.path();
    let _pinned = std::fs::copy(repo().join(".prototools"), dir.join(".prototools")).is_ok();
    let state = dir.join("state");
    let mut server = Server::start(dir, &state);
    let ready = server.ready(Duration::from_secs(300));
    let hub = ready["apps"]["hub"].as_str().unwrap();
    let tasks = ready["apps"]["tasks"].as_str().unwrap();
    assert!(hub.starts_with("http://hub.localhost:"), "{ready}");

    let input = json!({
        "chrome": chrome,
        "hub": hub,
        "tasks": tasks,
        "email": "camille@acme.test",
        "outbox": state.join("outbox"),
        "shots": std::env::var_os("STACKFORGE_SHOTS").map(PathBuf::from),
    });
    let output = Command::new("bun")
        .arg(repo().join("crates/sf-cli/tests/browser/hub.ts"))
        .arg(input.to_string())
        .current_dir(repo())
        .output()
        .unwrap();
    let said = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.status.success(), "{said}");
    assert!(said.contains("hub: ok"), "{said}");
}
