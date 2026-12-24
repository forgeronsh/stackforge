//! The Local Runtime end to end: a real app (`tests/app`, plain JavaScript against host-api/1)
//! on Bun, behind the front door, with its database, kv, blob, queue, timer, durable steps,
//! secret and the Trust refusals, then a reload that keeps the data. It needs Bun on the PATH
//! (`scripts/setup` installs it), or STACKFORGE_TEST_JS naming another runtime.

#![cfg(test)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sf_serve::{DevConfig, DevEvent};

fn request(url: &str, method: &str, path: &str, body: Option<&Value>) -> (u16, String) {
    let address = url.trim_start_matches("http://");
    let mut stream = TcpStream::connect(address).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let body = body.map(Value::to_string).unwrap_or_default();
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\nContent-Type: application/json\r\nX-Stackforge-Ticket: tkt_from_the_client\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let status = response.get(9..12).unwrap().parse().unwrap();
    let (head, rest) = response.split_once("\r\n\r\n").unwrap();
    // Chunked bodies: keep the data lines only.
    let text = if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        rest.split("\r\n")
            .collect::<Vec<_>>()
            .chunks(2)
            .filter_map(|pair| pair.get(1).copied())
            .collect::<String>()
    } else {
        rest.to_owned()
    };
    (status, text)
}

fn get_json(url: &str, path: &str) -> Value {
    let (status, body) = request(url, "GET", path, None);
    assert_eq!(status, 200, "GET {path}: {body}");
    serde_json::from_str(&body).unwrap_or_else(|_| panic!("GET {path}: not JSON: {body}"))
}

fn eventually(what: &str, mut check: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if check() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("{what} did not happen within 10 s");
}

fn copy_dir(from: &PathBuf, to: &PathBuf) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
}

#[test]
fn runs_an_app_end_to_end() {
    let root = std::env::temp_dir().join(format!("sf-dev-e2e-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    let bundle = root.join("bundle");
    copy_dir(
        &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/app"),
        &bundle,
    );
    // The app runs in the project root: a proto shim of Bun (as in CI) finds its version there.
    let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let _pinned = std::fs::copy(workspace.join(".prototools"), root.join(".prototools")).is_ok();
    let events: Arc<Mutex<Vec<DevEvent>>> = Arc::default();
    let seen = Arc::clone(&events);
    let config = DevConfig {
        project_root: root.clone(),
        bundle_dir: bundle.clone(),
        state_dir: None,
        port: 0,
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        secrets: BTreeMap::from([("NOTES_KEY".to_owned(), "local-value".to_owned())]),
        as_person: None,
    };
    let handle = match sf_serve::start(config, move |event| seen.lock().unwrap().push(event)) {
        Ok(handle) => handle,
        Err(error) => {
            let logs: Vec<String> = events
                .lock()
                .unwrap()
                .iter()
                .filter_map(|e| match e {
                    DevEvent::AppLog { line, .. } => Some(line.clone()),
                    _ => None,
                })
                .collect();
            panic!(
                "the Local Runtime starts (is Bun on the PATH? run scripts/setup): {error:?}\n{}",
                logs.join("\n")
            );
        }
    };
    let url = handle.url().to_owned();
    let count =
        |f: &dyn Fn(&DevEvent) -> bool| events.lock().unwrap().iter().filter(|e| f(e)).count();
    assert_eq!(
        count(&|e| matches!(e, DevEvent::Migrated { name, .. } if name == "20261217090000_notes")),
        1
    );

    // Assets come from the bundle, without the app.
    let (status, page) = request(&url, "GET", "/", None);
    assert_eq!(status, 200);
    assert!(page.contains("<h1>Notes</h1>"));

    // Database through host-api/1, then a queue delivery that acts with its own ticket.
    let (status, created) = request(&url, "POST", "/notes", Some(&json!({ "text": "first" })));
    assert_eq!(status, 200, "{created}");
    assert_eq!(get_json(&url, "/notes"), json!([[1, "first"]]));
    eventually("the queue delivery", || {
        get_json(&url, "/kv/seen:1") == json!("yes")
    });

    // A timer fires once; its durable step keeps a retry from doing the work again.
    let set = get_json(&url, "/later");
    assert_eq!(set["ok"], true, "{set}");
    eventually("the timer", || {
        get_json(&url, "/kv/fired:soon") == set["result"]["id"]
    });

    // Blobs stream over the HTTP binding, with range and metadata.
    assert_eq!(
        get_json(&url, "/blob"),
        json!({ "put": 200, "status": 206, "body": "blob", "owner": "lea" })
    );

    // Secrets and the Trust refusals, audited.
    assert_eq!(get_json(&url, "/secret"), json!(11));
    // Without --as, the front door says the local developer holds every level of the app.
    let actor = get_json(&url, "/actor");
    assert_eq!(actor["id"], sf_serve::LOCAL_PERSON, "{actor}");
    assert_eq!(actor["levels"], json!(["read", "write", "delete", "admin"]));
    assert_eq!(get_json(&url, "/forbidden"), json!("resource_not_declared"));
    assert_eq!(get_json(&url, "/forged"), json!("ticket_invalid"));
    let audited = |reason: &str| {
        count(&|e| matches!(e, DevEvent::Audit { event } if event["reason"] == reason))
    };
    assert_eq!(audited("resource_not_declared"), 1);
    assert_eq!(audited("ticket_invalid"), 1);
    assert!(
        count(
            &|e| matches!(e, DevEvent::Audit { event } if event["op"] == "secret.get" && event["actor"]["id"] == sf_serve::LOCAL_PERSON)
        ) >= 1
    );

    // Each request, delivery and timer left a run, with the calls it made to the host.
    let data = root.join(".stackforge/dev/data");
    let read = |op: &str, args: &Value| {
        sf_host::Telemetry::read_folder(&data)
            .unwrap()
            .answer(op, args)
            .unwrap()
    };
    for kind in ["request", "queue", "timer"] {
        eventually(kind, || {
            read("admin.logs.search", &json!({ "kind": kind }))["runs"]
                .as_array()
                .unwrap()
                .iter()
                .any(|run| run["ms"].is_number())
        });
    }
    let asked = read("admin.logs.search", &json!({ "text": "/secret" }));
    let id = asked["runs"][0]["id"].as_str().unwrap();
    let detail = &read("admin.logs.run", &json!({ "run": id }))["detail"];
    assert_eq!(detail["run"]["status"], 200, "{detail}");
    assert_eq!(detail["calls"][0]["op"], "secret.get", "{detail}");
    assert!(!detail.to_string().contains("local-value"), "{detail}");

    // A reload restarts the app on the new bundle and keeps the data.
    std::fs::write(
        bundle.join("migrations/20261217100000_tags.sql"),
        "ALTER TABLE notes ADD COLUMN tag TEXT;",
    )
    .unwrap();
    handle.reload(None).unwrap();
    assert_eq!(
        count(&|e| matches!(e, DevEvent::Migrated { name, .. } if name == "20261217100000_tags")),
        1
    );
    assert_eq!(get_json(&url, "/notes"), json!([[1, "first"]]));

    // Without the app's token, the host answers before reading the body.
    let socket = root.join(".stackforge/dev/run/host.sock");
    let mut stream = std::os::unix::net::UnixStream::connect(&socket).unwrap();
    write!(
        stream,
        "POST /host-api/1/kv.get HTTP/1.1\r\nHost: host\r\nConnection: close\r\nContent-Length: 8\r\n\r\nnot json"
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.1 401"), "{response}");
    assert!(response.contains("\"unauthenticated\""), "{response}");

    handle.shutdown();
    assert!(request_fails(&url));
    std::fs::remove_dir_all(&root).unwrap();
}

fn request_fails(url: &str) -> bool {
    TcpStream::connect(url.trim_start_matches("http://")).is_err()
}
