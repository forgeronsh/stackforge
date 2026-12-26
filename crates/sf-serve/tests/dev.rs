//! The Local Runtime end to end: a real app (`tests/app`, plain JavaScript against host-api/1)
//! on Bun, behind the front door, with its database, kv, blob, queue, timer, durable steps,
//! secret and the Trust refusals, then a reload that keeps the data; then what the developer meets
//! on the way: a version that does not start, an app that crashes, a job run by hand. It needs Bun on the PATH
//! (`scripts/setup` installs it), or STACKFORGE_TEST_JS naming another runtime.

#![cfg(test)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sf_serve::dev::default_state_dir;
use sf_serve::dev_control::{AskError, ask};
use sf_serve::{DevConfig, DevError, DevEvent, DevHandle};

/// The whole response, as it came.
fn request_raw(url: &str, method: &str, path: &str, body: Option<&Value>) -> String {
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
    response
}

fn request(url: &str, method: &str, path: &str, body: Option<&Value>) -> (u16, String) {
    let response = request_raw(url, method, path, body);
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
        reset: false,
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

    // Without a key the models are simulated; the answer streams, and its cost is audited.
    let ai = get_json(&url, "/ai");
    assert_eq!(ai["said"], "Simulated answer to: Sum up my notes.", "{ai}");
    assert_eq!(ai["last"]["reply"]["result"]["reason"], "stop", "{ai}");
    assert_eq!(
        count(
            &|e| matches!(e, DevEvent::Audit { event } if event["op"] == "ai.generate" && event["details"].as_str().is_some_and(|d| d.contains(r#""served_by":"simulated""#)))
        ),
        1
    );

    // Secrets and the Trust refusals, audited.
    assert_eq!(get_json(&url, "/secret"), json!(11));
    // `app.url`: where people reach the app.
    assert_eq!(get_json(&url, "/origin"), json!(url));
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

    // What another service posts reaches the app once its host knows who sent it.
    let post = |name: &str, state: &str| {
        let sent = json!({ "value": [{ "clientState": state, "id": "from outside" }] });
        request(&url, "POST", &format!("/_sf/hooks/{name}"), Some(&sent))
    };
    assert_eq!(post("mail-moved", "a guess").0, 401);
    assert_eq!(post("nothing", "local-value").0, 404);
    assert_eq!(post("no-secret", "local-value").0, 503);
    assert_eq!(
        request(
            &url,
            "POST",
            "/_sf/hooks/mail-moved?validationToken=a%20b",
            None
        ),
        (200, "a b".to_owned())
    );
    assert_eq!(
        post("mail-moved", "local-value"),
        (200, "Received.".to_owned())
    );
    eventually("the webhook", || {
        get_json(&url, "/notes") == json!([[1, "first"], [2, "from outside"]])
    });

    // A developer hands it one without the service: nothing to sign.
    let control = |path: &str, body: &Value| ask(&default_state_dir(&root), path, body);
    let listed = control("/webhooks", &json!({})).unwrap();
    assert_eq!(listed["webhooks"][0]["name"], "mail-moved", "{listed}");
    let body = json!({ "value": [{ "id": "by hand" }] });
    let hand = json!({ "name": "mail-moved", "id": "d1", "data": body });
    control("/webhooks/send", &hand).unwrap();
    control("/webhooks/send", &hand).unwrap();
    eventually("the simulated webhook", || {
        get_json(&url, "/notes") == json!([[1, "first"], [2, "from outside"], [3, "by hand"]])
    });
    let unknown = control("/webhooks/send", &json!({ "name": "nothing" }));
    assert!(matches!(unknown, Err(AskError::Refused(_))));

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
    assert_eq!(
        get_json(&url, "/notes"),
        json!([[1, "first"], [2, "from outside"], [3, "by hand"]])
    );

    // Without the app's token, the host answers before reading the body.
    let socket = std::fs::read_dir(root.join(".stackforge/dev/run"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.to_string_lossy().contains("/host-"))
        .unwrap();
    let mut stream = std::os::unix::net::UnixStream::connect(&socket).unwrap();
    write!(
        stream,
        "POST /host-api/1/kv.get HTTP/1.1\r\nHost: host\r\nConnection: close\r\nContent-Length: 8\r\n\r\nnot json"
    )
    .unwrap();
    // Closed with the body unread, the connection may end as a reset, after the answer.
    let mut response = Vec::new();
    let _reset = stream.read_to_end(&mut response);
    let response = String::from_utf8(response).unwrap();
    assert!(response.starts_with("HTTP/1.1 401"), "{response}");
    assert!(response.contains("\"unauthenticated\""), "{response}");

    handle.shutdown();
    assert!(request_fails(&url));
    std::fs::remove_dir_all(&root).unwrap();
}

fn request_fails(url: &str) -> bool {
    TcpStream::connect(url.trim_start_matches("http://")).is_err()
}

/// A copy of `tests/app` that runs in the Local Runtime, and what it told.
struct Dev {
    root: PathBuf,
    bundle: PathBuf,
    events: Arc<Mutex<Vec<DevEvent>>>,
    handle: Option<DevHandle>,
}

impl Dev {
    fn config(root: &Path) -> DevConfig {
        DevConfig {
            project_root: root.to_path_buf(),
            bundle_dir: root.join("bundle"),
            state_dir: None,
            port: 0,
            js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
                .map_or_else(|| "bun".into(), PathBuf::from),
            secrets: BTreeMap::new(),
            as_person: None,
            reset: false,
        }
    }

    fn start(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("sf-dev-{name}-{}", std::process::id()));
        let _fresh = std::fs::remove_dir_all(&root).is_ok();
        let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        copy_dir(&crate_dir.join("tests/app"), &root.join("bundle"));
        let _pinned = std::fs::copy(
            crate_dir.join("../../.prototools"),
            root.join(".prototools"),
        )
        .is_ok();
        let mut dev = Self {
            bundle: root.join("bundle"),
            events: Arc::default(),
            handle: None,
            root,
        };
        dev.open(Self::config(&dev.root)).unwrap();
        dev
    }

    fn open(&mut self, config: DevConfig) -> Result<(), DevError> {
        let seen = Arc::clone(&self.events);
        self.handle = Some(sf_serve::start(config, move |event| {
            seen.lock().unwrap().push(event);
        })?);
        Ok(())
    }

    fn handle(&self) -> &DevHandle {
        self.handle.as_ref().unwrap()
    }

    fn url(&self) -> String {
        self.handle().url().to_owned()
    }

    fn saw(&self, wanted: impl Fn(&DevEvent) -> bool) -> bool {
        self.events.lock().unwrap().iter().any(wanted)
    }

    fn write(&self, file: &str, text: &str) {
        std::fs::write(self.bundle.join(file), text).unwrap();
    }

    fn ask(&self, path: &str, body: &Value) -> Result<Value, AskError> {
        ask(&default_state_dir(&self.root), path, body)
    }
}

impl Drop for Dev {
    fn drop(&mut self) {
        drop(self.handle.take());
        let _removed = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn a_version_that_does_not_start_leaves_the_last_good_one() {
    let mut dev = Dev::start("versions");
    let url = dev.url();
    let (status, _) = request(&url, "POST", "/notes", Some(&json!({ "text": "kept" })));
    assert_eq!(status, 200);

    // A migration that fails, then code that throws as it loads.
    dev.write(
        "migrations/20261218000000_bad.sql",
        "ALTER TABLE nowhere ADD x;",
    );
    let error = dev.handle().reload(None).unwrap_err();
    assert!(matches!(error, DevError::Host(_)), "{error}");
    assert_eq!(get_json(&url, "/notes"), json!([[1, "kept"]]));
    std::fs::remove_file(dev.bundle.join("migrations/20261218000000_bad.sql")).unwrap();
    let good = std::fs::read_to_string(dev.bundle.join("worker/index.js")).unwrap();
    dev.write("worker/index.js", "throw new Error('no such luck');");
    let error = dev.handle().reload(None).unwrap_err();
    assert!(matches!(error, DevError::App(_)), "{error}");
    assert_eq!(get_json(&url, "/notes"), json!([[1, "kept"]]));

    // A good version replaces it, and the request in progress is answered by the one it began on.
    dev.write(
        "worker/index.js",
        &good.replace("return json(\"slow\")", "return json(\"new\")"),
    );
    let slow = std::thread::spawn({
        let url = url.clone();
        move || get_json(&url, "/slow")
    });
    std::thread::sleep(Duration::from_millis(300));
    dev.handle().reload(None).unwrap();
    assert_eq!(get_json(&url, "/slow"), json!("new"));
    assert_eq!(slow.join().unwrap(), json!("slow"));
    // The new version takes the jobs over.
    let set = get_json(&url, "/later");
    eventually("the timer after the reload", || {
        get_json(&url, "/kv/fired:soon") == set["result"]["id"]
    });

    // A second runtime on the same project is refused; a reset starts from nothing.
    let second = sf_serve::start(Dev::config(&dev.root), |_| {});
    assert!(matches!(second, Err(DevError::AlreadyRunning(_))));
    assert_eq!(get_json(&url, "/notes"), json!([[1, "kept"]]));
    drop(dev.handle.take());
    dev.open(DevConfig {
        reset: true,
        ..Dev::config(&dev.root)
    })
    .unwrap();
    assert_eq!(get_json(&dev.url(), "/notes"), json!([]));
}

#[test]
fn an_app_that_crashes_or_hangs_starts_again() {
    let dev = Dev::start("crash");
    let url = dev.url();
    assert_eq!(get_json(&url, "/crash"), json!("soon"));
    eventually("the crash", || {
        dev.saw(
            |e| matches!(e, DevEvent::AppExited { status } if status.contains("exit status: 1")),
        )
    });
    assert!(dev.saw(
        |e| matches!(e, DevEvent::AppLog { line, .. } if line.contains("crashed on purpose"))
    ));
    assert_eq!(get_json(&url, "/kv/none"), Value::Null);

    // A loop that never ends: killed, and the next request finds a new process.
    let stuck = std::thread::spawn({
        let url = url.clone();
        move || {
            TcpStream::connect(url.trim_start_matches("http://")).and_then(|mut s| {
                write!(
                    s,
                    "GET /block HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"
                )?;
                s.read_to_string(&mut String::new())
            })
        }
    });
    let deadline = Instant::now() + Duration::from_secs(40);
    while !dev.saw(|e| matches!(e, DevEvent::AppExited { status } if status.contains("blocked"))) {
        assert!(Instant::now() < deadline, "the blocked app was not killed");
        std::thread::sleep(Duration::from_millis(200));
    }
    let _answered = stuck.join().unwrap();
    assert_eq!(get_json(&url, "/kv/none"), Value::Null);
}

#[test]
fn the_runs_of_an_app_happen_once_whatever_stops() {
    let dev = Dev::start("runs");
    let url = dev.url();
    let start = |input: &Value| {
        let (status, body) = request(&url, "POST", "/run", Some(input));
        assert_eq!(status, 200, "{body}");
        let run: Value = serde_json::from_str(&body).unwrap();
        run["id"].as_str().unwrap().to_owned()
    };
    let state =
        |name: &str, id: &str| get_json(&url, &format!("/run/{name}/{id}"))["state"].clone();

    // A slow run does not hold the next one.
    let slow = start(&json!({ "text": "slow", "slow": 4000 }));
    let quick = start(&json!({ "text": "quick" }));
    eventually("the quick run", || state("write", &quick) == "done");
    assert_eq!(state("write", &slow), "running");
    eventually("the slow run", || state("write", &slow) == "done");

    // The process dies right after a step: the run goes on after it, and writes nothing twice.
    let crash = start(&json!({ "text": "crash", "crash": true }));
    let retried = |e: &DevEvent| matches!(e, DevEvent::Fired { run_id, error: Some(error), .. } if *run_id == crash && error.contains("tried again in 10 s"));
    eventually("the failed attempt", || dev.saw(retried));
    let deadline = Instant::now() + Duration::from_secs(30);
    while state("write", &crash) != "done" {
        assert!(Instant::now() < deadline, "the run did not start again");
        std::thread::sleep(Duration::from_millis(200));
    }
    let texts = get_json(&url, "/notes");
    let texts: Vec<&str> = texts
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n[1].as_str().unwrap())
        .collect();
    assert_eq!(
        texts.iter().filter(|t| **t == "crash").count(),
        1,
        "{texts:?}"
    );

    // A timer set for tomorrow is listed, then made due by hand.
    let timer = start(&json!({ "text": "later", "in": 86_400_000 }));
    let listed = dev.ask("/jobs", &json!({})).unwrap();
    assert_eq!(listed["schedules"][0]["timers"][0]["id"], timer.as_str());
    let ran = dev
        .ask("/jobs/run", &json!({ "name": "reminders" }))
        .unwrap();
    assert_eq!(ran["timers"], 1);
    eventually("the timer", || state("reminders", &timer) == "done");
}

#[test]
fn the_apps_code_opens_no_connection_of_its_own() {
    let dev = Dev::start("closed");
    let refused = get_json(&dev.url(), "/closed");
    let fetch = refused["fetch"].as_str().unwrap();
    assert!(fetch.contains("fetch to example.com") && fetch.contains("ctx.http.fetch"));
    assert!(!fetch.contains("key"), "{fetch}");
    assert!(refused["socket"].as_str().unwrap().contains("WebSocket"));
    assert_eq!(refused["env"], serde_json::json!([]));
    assert_eq!(refused["inline"], "inline");
}

/// A service with accounts: `/token` gives `a-1`, then `a-2`; `/me` refuses `a-1`, as if someone
/// had taken it back, and tells who called otherwise.
fn service() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        let mut given = 0;
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut got = String::new();
            let mut buffer = [0_u8; 2048];
            while !(got.starts_with("GET") && got.contains("\r\n\r\n"))
                && !got.contains("client_secret=")
            {
                let read = stream.read(&mut buffer).unwrap();
                assert!(read > 0, "{got}");
                got.push_str(std::str::from_utf8(&buffer[..read]).unwrap());
            }
            let (status, body) = if got.starts_with("POST /token ") {
                given += 1;
                let body = json!({
                    "access_token": format!("a-{given}"), "refresh_token": "r", "expires_in": 3600,
                });
                (200, body)
            } else {
                let refused = got.contains("Bearer a-1\r\n");
                let known = got.contains("Bearer a-2\r\n");
                (if refused { 401 } else { 200 }, Value::from(known))
            };
            let body = body.to_string();
            write!(
                stream,
                "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    origin
}

#[test]
fn a_developer_connects_an_account_and_the_app_calls_with_it() {
    let dev = Dev::start("accounts");
    let mut manifest: Value =
        serde_json::from_str(&std::fs::read_to_string(dev.bundle.join("manifest.json")).unwrap())
            .unwrap();
    manifest["permissions"]["connectors.use"] = json!({ "level": "sensitive" });
    manifest["connectors"]["crm"] = json!({
        "type": "oauth2", "mode": "delegated", "scopes": ["read"], "why": "Reads it.",
    });
    dev.write("manifest.json", &manifest.to_string());
    let origin = service();
    let settings = [
        ("URL", origin.clone()),
        ("AUTHORIZE_URL", format!("{origin}/authorize")),
        ("TOKEN_URL", format!("{origin}/token")),
        ("CLIENT_ID", "c".to_owned()),
    ];
    let mut secrets: BTreeMap<String, String> = settings
        .into_iter()
        .map(|(end, value)| (format!("CONNECTOR_CRM_{end}"), value))
        .collect();
    let handle = dev.handle();
    handle.set_secrets(secrets.clone());
    handle.reload(None).unwrap();
    assert!(dev.saw(|e| matches!(e, DevEvent::Warning { message } if message.contains("CONNECTOR_CRM_CLIENT_SECRET="))));
    secrets.insert("CONNECTOR_CRM_CLIENT_SECRET".into(), "s".into());
    handle.set_secrets(secrets);
    handle.reload(None).unwrap();

    let before = get_json(&dev.url(), "/connector/crm");
    assert_eq!(before[0]["result"]["connected"], false);
    assert_eq!(before[0]["result"]["connect"], "/_sf/connect/crm");
    assert_eq!(before[1]["error"]["code"], "SF4022");

    let head = |path: &str| request_raw(&dev.url(), "GET", path, None);
    let start = head("/_sf/connect/crm?return=/crm");
    let location = |head: &str| {
        let line = head.lines().find(|l| l.starts_with("location: "));
        line.unwrap()["location: ".len()..].to_owned()
    };
    let away = location(&start);
    assert!(away.starts_with(&format!("{origin}/authorize?")), "{away}");
    let state = away.split('&').find(|p| p.starts_with("state=")).unwrap();
    let back = head(&format!("/_sf/connect/callback?code=c&{state}"));
    assert_eq!(location(&back), "/crm");

    // The first access is refused: it is renewed, and the app sees the answer only.
    let after = get_json(&dev.url(), "/connector/crm");
    assert_eq!(after[0]["result"]["connected"], true);
    assert_eq!(after[1]["result"]["status"], 200, "{after}");
    assert!(!after.to_string().contains("a-2"));
}

#[test]
fn jobs_run_by_hand_and_say_why_they_fail() {
    let dev = Dev::start("jobs");
    let url = dev.url();
    let manifest = std::fs::read_to_string(dev.bundle.join("manifest.json")).unwrap();
    let mut manifest: Value = serde_json::from_str(&manifest).unwrap();
    manifest["jobs"] = json!({ "digest": { "cron": "0 3 * * *", "timezone": "Europe/Paris" } });
    dev.write("manifest.json", &manifest.to_string());
    dev.handle().reload(None).unwrap();

    // The secret has no value here: told once, not at each reload.
    dev.handle().reload(None).unwrap();
    let told = |e: &&DevEvent| matches!(e, DevEvent::Warning { message } if message.contains("NOTES_KEY=...` to .env.local"));
    assert_eq!(dev.events.lock().unwrap().iter().filter(told).count(), 1);
    assert_eq!(get_json(&url, "/secret"), json!("unavailable"));
    let secrets = BTreeMap::from([("NOTES_KEY".to_owned(), "four".to_owned())]);
    dev.handle().set_secrets(secrets);
    dev.handle().reload(None).unwrap();
    assert_eq!(get_json(&url, "/secret"), json!(4));

    // The cron that fires at night runs now, with a run id of its own.
    eventually("the cron's next time", || {
        dev.ask("/jobs", &json!({})).unwrap()["crons"][0]["next_at"].is_string()
    });
    let ran = dev.ask("/jobs/run", &json!({ "name": "digest" })).unwrap();
    assert_eq!(ran["ok"], true, "{ran}");
    assert_eq!(get_json(&url, "/kv/fired:digest"), ran["run_id"]);

    // A timer set for tomorrow is made due, and its failure says why.
    let set = get_json(&url, "/later?in=86400000&fail");
    assert_eq!(set["ok"], true, "{set}");
    let listed = dev.ask("/jobs", &json!({})).unwrap();
    assert_eq!(
        listed["schedules"][0]["timers"][0]["id"],
        set["result"]["id"]
    );
    let ran = dev
        .ask("/jobs/run", &json!({ "name": "reminders" }))
        .unwrap();
    assert_eq!(ran["timers"], 1);
    eventually("the timer's failure", || {
        dev.saw(|e| {
            matches!(e, DevEvent::Fired { source: "timer", error: Some(error), .. }
            if error == "CONFLICT: Not now. (attempt 1 of 5: it will be tried again)")
        })
    });

    let unknown = dev
        .ask("/jobs/run", &json!({ "name": "nothing" }))
        .unwrap_err();
    assert!(matches!(unknown, AskError::Refused(_)), "{unknown}");
    let nobody = ask(Path::new("/nowhere"), "/jobs", &json!({})).unwrap_err();
    assert!(matches!(nobody, AskError::NotRunning), "{nobody}");
}
