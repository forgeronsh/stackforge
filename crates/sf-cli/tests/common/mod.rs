//! What the end-to-end tests share: the real binary run with `--json`, `dev` as a child
//! process, and a tiny HTTP client.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

use serde_json::Value;

pub const BIN: &str = env!("CARGO_BIN_EXE_stackforge");

pub fn repo() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .canonicalize()
        .unwrap()
}

/// Runs `stackforge <args> --json` in `dir`; the exit code and the event lines.
pub fn stackforge(dir: &Path, args: &[&str]) -> (i32, Vec<Value>) {
    let output = Command::new(BIN)
        .args(args)
        .arg("--json")
        .current_dir(dir)
        .env("STACKFORGE_PACKAGES", repo().join("packages"))
        // Nobody signed in, whoever runs the tests: `--owner me` is `local`.
        .env("STACKFORGE_HOME", repo().join("target/nobody-signed-in"))
        .output()
        .unwrap();
    let events = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    (output.status.code().unwrap_or(-1), events)
}

pub fn end(events: &[Value]) -> &Value {
    events
        .iter()
        .rev()
        .find(|e| e["event"] == "end")
        .expect("an end event")
}

pub struct DevProcess {
    child: Child,
    lines: std::sync::mpsc::Receiver<String>,
}

impl Drop for DevProcess {
    /// A test that fails leaves no process behind.
    fn drop(&mut self) {
        let _killed = self.child.kill();
        let _reaped = self.child.wait();
    }
}

impl DevProcess {
    pub fn start(project: &Path) -> Self {
        Self::spawn(project, &["dev", "--port", "0", "--json"])
    }

    /// Any command that runs until Ctrl+C, with `--json` among its `args`.
    pub fn spawn(dir: &Path, args: &[&str]) -> Self {
        let mut child = Command::new(BIN)
            .args(args)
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

    pub fn ready_url(&mut self, within: Duration) -> String {
        let ready = self.wait("ready", within, |e| e["event"] == "ready");
        ready["url"].as_str().unwrap().to_owned()
    }

    /// The next event of the terminal that `wanted` accepts.
    pub fn wait(&mut self, what: &str, within: Duration, wanted: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + within;
        let mut seen = Vec::new();
        while Instant::now() < deadline {
            let Ok(line) = self.lines.recv_timeout(Duration::from_millis(500)) else {
                assert!(
                    self.child.try_wait().unwrap().is_none(),
                    "it stopped before {what}: {seen:#?}"
                );
                continue;
            };
            let event: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
            if wanted(&event) {
                return event;
            }
            seen.push(line);
        }
        panic!("not in time: {what}: {seen:#?}");
    }

    pub fn stop(mut self) {
        // Ctrl+C, as a person would: dev stops the runtime and the worker itself.
        let _sent = Command::new("kill")
            .args(["-INT", &self.child.id().to_string()])
            .status();
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline {
            if let Ok(Some(status)) = self.child.try_wait() {
                assert!(status.success(), "it exits 0 on Ctrl+C, got {status}");
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _killed = self.child.kill();
        panic!("it did not stop on Ctrl+C");
    }
}

/// One MCP request at `/mcp`: the metadata in `_meta`, mirrored in the headers.
pub fn mcp(base: &str, method: &str, params: &str, name: Option<&str>) -> Value {
    let mut params: Value = serde_json::from_str(params).unwrap();
    params["_meta"] = serde_json::json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "e2e", "version": "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {}
    });
    let body = serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
    let mut headers = vec![
        ("Accept", "application/json, text/event-stream"),
        ("MCP-Protocol-Version", "2026-07-28"),
        ("Mcp-Method", method),
    ];
    if let Some(name) = name {
        headers.push(("Mcp-Name", name));
    }
    send(base, "POST", "/mcp", Some(&body.to_string()), &headers)
}

/// A tiny HTTP/1.1 client: one request, `Connection: close`, the JSON body back.
pub fn http(base: &str, method: &str, path: &str, body: Option<&str>) -> Value {
    send(base, method, path, body, &[])
}

fn send(
    base: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
    headers: &[(&str, &str)],
) -> Value {
    let authority = base
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap()
        .to_owned();
    let mut stream = TcpStream::connect(&authority).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .unwrap();
    let body = body.unwrap_or("");
    let extra: String = headers
        .iter()
        .map(|(k, v)| format!("{k}: {v}\r\n"))
        .collect();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {authority}\r\nContent-Type: application/json\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let (head, rest) = response.split_once("\r\n\r\n").unwrap();
    let payload = if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        dechunk(rest)
    } else {
        rest.to_owned()
    };
    serde_json::from_str(&payload).unwrap_or_else(|_| panic!("not JSON: {head}\n{payload}"))
}

fn dechunk(mut text: &str) -> String {
    let mut out = String::new();
    while let Some((size, rest)) = text.split_once("\r\n") {
        let n = usize::from_str_radix(size.trim(), 16).unwrap_or(0);
        if n == 0 {
            break;
        }
        out.push_str(&rest[..n]);
        text = &rest[n + 2..];
    }
    out
}
