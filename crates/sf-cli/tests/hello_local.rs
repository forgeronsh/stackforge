//! Phase 1, "hello local", end to end with the real binary: `create` a project from the hello
//! template, `build` it into a .sfb that matches the C1 and C2 JSON Schemas and bundle.json,
//! then `dev` it in the Local Runtime and call an action and a query over HTTP.
//!
//! It needs Bun, the project's runtime, as the CI has: it never skips.

#![cfg(test)]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

use serde_json::Value;

const BIN: &str = env!("CARGO_BIN_EXE_stackforge");

fn repo() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .canonicalize()
        .unwrap()
}

fn stackforge(dir: &Path, args: &[&str]) -> (i32, Vec<Value>) {
    let output = Command::new(BIN)
        .args(args)
        .arg("--json")
        .current_dir(dir)
        .env("STACKFORGE_PACKAGES", repo().join("packages"))
        .output()
        .unwrap();
    let events = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    (output.status.code().unwrap_or(-1), events)
}

fn schema(name: &str) -> jsonschema::Validator {
    let text = std::fs::read_to_string(repo().join("schemas").join(format!("{name}.schema.json")))
        .unwrap();
    jsonschema::validator_for(&serde_json::from_str(&text).unwrap()).unwrap()
}

fn end(events: &[Value]) -> &Value {
    events
        .iter()
        .rev()
        .find(|e| e["event"] == "end")
        .expect("an end event")
}

#[test]
fn create_build_and_dev_the_hello_app() {
    let work = tempfile::tempdir().unwrap();

    // create
    let (code, events) = stackforge(work.path(), &["create", "hello-e2e", "--owner", "me"]);
    assert_eq!(code, 0, "create: {events:#?}");
    assert_eq!(end(&events)["app"], "local.hello-e2e");
    let project = work.path().join("hello-e2e");
    assert!(project.join("node_modules/@stackforge/build").exists());

    // a second create in the same folder is refused: SF0003, exit 1
    let (code, events) = stackforge(work.path(), &["create", "hello-e2e", "--owner", "me"]);
    assert_eq!(code, 1);
    assert!(events.iter().any(|e| e["code"] == "SF0003"), "{events:#?}");

    // build
    let (code, events) = stackforge(&project, &["build"]);
    assert_eq!(code, 0, "build: {events:#?}");
    let done = end(&events);
    let sfb = PathBuf::from(done["bundle"].as_str().unwrap());
    assert!(
        sfb.ends_with(".stackforge/dist/hello-e2e-0.1.0.sfb"),
        "{sfb:?}"
    );
    let files = sf_bundle::read_sfb(&sfb).unwrap();
    let index = sf_bundle::index(&files).unwrap();
    assert!(
        schema("bundle").is_valid(&index),
        "bundle.json against its schema"
    );
    assert_eq!(sf_bundle::verify(&index, &files), vec![]);
    let manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    let errors: Vec<String> = schema("manifest")
        .iter_errors(&manifest)
        .map(|e| e.to_string())
        .collect();
    assert!(
        errors.is_empty(),
        "manifest.json against its schema: {errors:#?}"
    );
    assert_eq!(done["digest"], sf_bundle::digest(&index).unwrap().as_str());
    assert_eq!(done["sealed"], false);

    // the same source builds the same bytes
    let first = std::fs::read(&sfb).unwrap();
    let (code, _) = stackforge(&project, &["build"]);
    assert_eq!(code, 0);
    assert_eq!(
        std::fs::read(&sfb).unwrap(),
        first,
        "a rebuild gives the same .sfb"
    );

    // dev: the Local Runtime, an action, a query
    let mut dev = DevProcess::start(&project);
    let url = dev.ready_url(Duration::from_secs(120));
    let said = http(
        &url,
        "POST",
        "/api/greetings.sayHello",
        Some(r#"{"name":"Ada"}"#),
    );
    assert_eq!(said["ok"], true, "{said}");
    assert_eq!(said["result"]["message"], "Hello, Ada!");
    let listed = http(&url, "GET", "/api/greetings.list", None);
    assert_eq!(listed["ok"], true, "{listed}");
    assert!(listed.to_string().contains("Ada"), "{listed}");

    // MCP: the same app, as tools for Claude (revision 2026-07-28, one POST per request)
    let tools = mcp(&url, "tools/list", r#"{}"#, None);
    let names: Vec<&str> = tools["result"]["tools"]
        .as_array()
        .unwrap_or_else(|| panic!("{tools}"))
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(names, ["greetings_list", "greetings_sayHello"], "{tools}");
    let called = mcp(
        &url,
        "tools/call",
        r#"{"name":"greetings_sayHello","arguments":{"name":"Grace"}}"#,
        Some("greetings_sayHello"),
    );
    assert_eq!(
        called["result"]["structuredContent"]["message"], "Hello, Grace!",
        "{called}"
    );
    dev.stop();
}

struct DevProcess {
    child: Child,
    lines: std::sync::mpsc::Receiver<String>,
}

impl DevProcess {
    fn start(project: &Path) -> Self {
        let mut child = Command::new(BIN)
            .args(["dev", "--port", "0", "--json"])
            .current_dir(project)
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

    fn ready_url(&mut self, within: Duration) -> String {
        let deadline = Instant::now() + within;
        let mut seen = Vec::new();
        while Instant::now() < deadline {
            let Ok(line) = self.lines.recv_timeout(Duration::from_millis(500)) else {
                assert!(
                    self.child.try_wait().unwrap().is_none(),
                    "dev stopped: {seen:#?}"
                );
                continue;
            };
            let event: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
            if event["event"] == "ready" {
                return event["url"].as_str().unwrap().to_owned();
            }
            seen.push(line);
        }
        panic!("dev was not ready in time: {seen:#?}");
    }

    fn stop(mut self) {
        // Ctrl+C, as a person would: dev stops the runtime and the worker itself.
        let _sent = Command::new("kill")
            .args(["-INT", &self.child.id().to_string()])
            .status();
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline {
            if let Ok(Some(status)) = self.child.try_wait() {
                assert!(status.success(), "dev exits 0 on Ctrl+C, got {status}");
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _killed = self.child.kill();
        panic!("dev did not stop on Ctrl+C");
    }
}

/// One MCP request at `/mcp`: the metadata in `_meta`, mirrored in the headers.
fn mcp(base: &str, method: &str, params: &str, name: Option<&str>) -> Value {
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
fn http(base: &str, method: &str, path: &str, body: Option<&str>) -> Value {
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
