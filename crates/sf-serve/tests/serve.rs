//! The serve profile end to end: three apps on one server, each reached by its address, with
//! data of its own; an idle app stops and starts again on the next request; a blocked app is
//! killed by the watchdog. Needs Bun on the PATH (`scripts/setup`), or STACKFORGE_TEST_JS.

#![cfg(test)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sf_serve::serve::{AppConfig, ServeConfig, ServeEvent, quick_policy, serve};
use sf_supervisor::slot::StopReason;

/// One request to the server, to the app at `host`.
fn request(url: &str, host: &str, method: &str, path: &str, body: Option<&Value>) -> (u16, String) {
    let address = url.trim_start_matches("http://");
    let mut stream = TcpStream::connect(address).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .unwrap();
    let body = body.map(Value::to_string).unwrap_or_default();
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    let _read = stream.read_to_string(&mut response);
    let Some(status) = response.get(9..12).and_then(|s| s.parse().ok()) else {
        return (0, response);
    };
    let (head, rest) = response.split_once("\r\n\r\n").unwrap();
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

fn get_json(url: &str, host: &str, path: &str) -> Value {
    let (status, body) = request(url, host, "GET", path, None);
    assert_eq!(status, 200, "GET {host}{path}: {body}");
    serde_json::from_str(&body).unwrap_or_else(|_| panic!("GET {host}{path}: not JSON: {body}"))
}

fn eventually(what: &str, mut check: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if check() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("{what} did not happen within 15 s");
}

fn copy_dir(from: &Path, to: &Path) {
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

fn js_runtime() -> PathBuf {
    std::env::var_os("STACKFORGE_TEST_JS").map_or_else(|| "bun".into(), PathBuf::from)
}

/// A server root with `names` apps, each a copy of `tests/app`.
fn server_root(tag: &str, names: &[&str]) -> (PathBuf, Vec<AppConfig>) {
    let root = std::env::temp_dir().join(format!("sf-serve-{tag}-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    // The apps run in their bundle: a proto shim of Bun (as in CI) finds its version above it.
    std::fs::create_dir_all(&root).unwrap();
    let _pinned = std::fs::copy(
        crate_dir.join("../../.prototools"),
        root.join(".prototools"),
    )
    .is_ok();
    let apps = names
        .iter()
        .map(|name| {
            let bundle = root.join("bundles").join(name);
            copy_dir(&crate_dir.join("tests/app"), &bundle);
            AppConfig {
                name: (*name).to_owned(),
                bundle_dir: bundle,
                secrets: BTreeMap::from([("NOTES_KEY".to_owned(), format!("key-of-{name}"))]),
                always_on: false,
            }
        })
        .collect();
    (root, apps)
}

type Events = Arc<Mutex<Vec<ServeEvent>>>;

fn start(
    root: &Path,
    apps: Vec<AppConfig>,
    idle: Option<Duration>,
) -> (sf_serve::serve::ServeHandle, Events) {
    let events: Events = Arc::default();
    let seen = Arc::clone(&events);
    let config = ServeConfig {
        server: None,
        apps,
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.test".into()),
        js_runtime: js_runtime(),
        policy: quick_policy(idle),
        trust: None,
        install: None,
        sign_in: None,
    };
    let handle = serve(config, move |event| seen.lock().unwrap().push(event))
        .expect("the server starts (is Bun on the PATH? run scripts/setup)");
    (handle, events)
}

fn stopped(events: &Events, app: &str, reason: &StopReason) -> usize {
    events
        .lock()
        .unwrap()
        .iter()
        .filter(|e| matches!(e, ServeEvent::AppStopped { app: a, reason: r } if a == app && r == reason))
        .count()
}

#[test]
fn serves_three_apps_by_their_address() {
    let (root, apps) = server_root("three", &["notes", "tasks", "crm"]);
    let (handle, events) = start(&root, apps, None);
    let url = handle.url().to_owned();

    // Nothing runs before the first request.
    assert!(handle.metrics().iter().all(|m| !m.slot.running));

    // Built from source, with no official release to compare with: community, said once.
    assert!(events.lock().unwrap().iter().any(|e| matches!(
        e,
        ServeEvent::Integrity { status, reasons, banner: Some(_) }
            if status == "community" && reasons == &["SF6012".to_owned()]
    )));

    // Each app keeps its own data and its own secrets.
    for (name, text) in [
        ("notes", "a note"),
        ("tasks", "a task"),
        ("crm", "a company"),
    ] {
        let host = format!("{name}.acme.test");
        let (status, body) = request(
            &url,
            &host,
            "POST",
            "/notes",
            Some(&json!({ "text": text })),
        );
        assert_eq!(status, 200, "{name}: {body}");
    }
    assert_eq!(
        get_json(&url, "notes.acme.test", "/notes"),
        json!([[1, "a note"]])
    );
    assert_eq!(
        get_json(&url, "tasks.acme.test:8443", "/notes"),
        json!([[1, "a task"]])
    );
    assert_eq!(
        get_json(&url, "CRM.acme.test", "/notes"),
        json!([[1, "a company"]])
    );
    assert_eq!(
        get_json(&url, "crm.acme.test", "/secret"),
        json!("key-of-crm".len())
    );

    // Three processes, one per app; the queue of each app is delivered to that app.
    let pids: Vec<Value> = ["notes", "tasks", "crm"]
        .iter()
        .map(|n| get_json(&url, &format!("{n}.acme.test"), "/pid"))
        .collect();
    assert_ne!(pids[0], pids[1]);
    assert_ne!(pids[1], pids[2]);
    eventually("the queue deliveries", || {
        ["notes", "tasks", "crm"]
            .iter()
            .all(|n| get_json(&url, &format!("{n}.acme.test"), "/kv/seen:1") == json!("yes"))
    });

    // Assets are served without starting anything; an unknown address is a 404.
    let (status, page) = request(&url, "tasks.acme.test", "GET", "/", None);
    assert_eq!(status, 200);
    assert!(page.contains("<h1>Notes</h1>"));
    let (status, body) = request(&url, "billing.acme.test", "GET", "/notes", None);
    assert_eq!((status, body.as_str()), (404, "No app at this address."));
    let (status, _) = request(&url, "notes.other.test", "GET", "/notes", None);
    assert_eq!(status, 404);

    let metrics = handle.metrics();
    assert!(
        metrics.iter().all(|m| m.slot.running && m.slot.starts == 1),
        "{metrics:?}"
    );
    assert!(
        handle
            .metrics_text()
            .contains("stackforge_app_starts_total{app=\"crm\"} 1")
    );

    handle.shutdown();
    assert!(stopped(&events, "notes", &StopReason::Shutdown) == 1);
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn an_idle_app_stops_and_starts_again() {
    let (root, apps) = server_root("idle", &["notes"]);
    let (handle, events) = start(&root, apps, Some(Duration::from_secs(1)));
    let url = handle.url().to_owned();
    let (status, body) = request(
        &url,
        "notes.acme.test",
        "POST",
        "/notes",
        Some(&json!({ "text": "kept" })),
    );
    assert_eq!(status, 200, "{body}");
    let first = get_json(&url, "notes.acme.test", "/pid");

    eventually("the idle stop", || {
        stopped(&events, "notes", &StopReason::Idle) == 1
    });
    assert!(!handle.metrics()[0].slot.running);

    // The next request waits for the start, and the data is still there.
    assert_eq!(
        get_json(&url, "notes.acme.test", "/notes"),
        json!([[1, "kept"]])
    );
    let second = get_json(&url, "notes.acme.test", "/pid");
    assert_ne!(first, second);
    let m = &handle.metrics()[0].slot;
    assert_eq!((m.starts, m.idle_stops), (2, 1), "{m:?}");

    handle.shutdown();
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn the_watchdog_kills_a_blocked_app() {
    let (root, apps) = server_root("watchdog", &["notes", "tasks"]);
    let (handle, events) = start(&root, apps, None);
    let url = handle.url().to_owned();
    let first = get_json(&url, "notes.acme.test", "/pid");
    let _tasks = get_json(&url, "tasks.acme.test", "/pid");

    // The request that blocks the app fails once the watchdog kills it.
    let (status, _) = request(&url, "notes.acme.test", "GET", "/block", None);
    assert!(status == 0 || status >= 500, "{status}");
    // The connection drops as the process dies, a moment before the stop is told.
    eventually("the watchdog's kill", || {
        stopped(&events, "notes", &StopReason::Watchdog) == 1
    });

    // The other app was not touched, and the blocked one comes back on the next request.
    assert_eq!(handle.metrics()[1].slot.starts, 1);
    assert_eq!(stopped(&events, "tasks", &StopReason::Watchdog), 0);
    let second = get_json(&url, "notes.acme.test", "/pid");
    assert_ne!(first, second);
    assert_eq!(handle.metrics()[0].slot.watchdog_kills, 1);

    // Its log says so: the request that never ended is a failed run, with the reason.
    let log = sf_host::Telemetry::read_folder(&root.join("state/apps/notes/data")).unwrap();
    let failed = log
        .answer("admin.logs.search", &json!({ "failed": true }))
        .unwrap();
    assert_eq!(failed["runs"][0]["path"], "/block", "{failed}");
    assert!(failed["runs"][0]["error"]["type"].is_string(), "{failed}");

    handle.shutdown();
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_limit_set_on_an_app_answers_429_and_spares_the_others() {
    let (root, apps) = server_root("quotas", &["notes", "tasks"]);
    let (handle, _events) = start(&root, apps, None);
    let url = handle.url().to_owned();
    get_json(&url, "notes.acme.test", "/pid");
    let data = root.join("state/apps/notes/data");
    sf_host::set_quota(&data, "requests", Some(2)).unwrap();
    get_json(&url, "notes.acme.test", "/pid");
    let (status, body) = request(&url, "notes.acme.test", "GET", "/pid", None);
    assert_eq!(status, 429, "{body}");
    assert!(body.contains("RATE_LIMITED"), "{body}");
    get_json(&url, "tasks.acme.test", "/pid");
    handle.shutdown();
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_public_address_answers_anyone_with_what_the_app_opens() {
    let (root, apps) = server_root("public", &["notes", "tasks"]);
    let file = root.join("bundles/notes/manifest.json");
    let mut manifest: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    manifest["permissions"]["public.expose"] =
        json!({ "level": "sensitive", "targets": ["site.send", "/actor"] });
    std::fs::write(&file, manifest.to_string()).unwrap();
    let (handle, _events) = start(&root, apps, None);
    let url = handle.url().to_owned();
    let open = "notes-public.acme.test";

    let who = get_json(&url, open, "/actor");
    assert_eq!(who["kind"], "anyone");
    assert!(who["id"].as_str().unwrap().starts_with("v_"), "{who}");
    // The host answers the calls of the app for them.
    get_json(&url, open, "/kv/anything");
    // The door lets through the operations that are open, and nothing else of the platform.
    let (_, body) = request(&url, open, "POST", "/api/site.send", Some(&json!({})));
    // An action first asks for a proof of work.
    let asked: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(asked["error"]["code"], "PROOF_REQUIRED", "{body}");
    for path in [
        "/api/site.other",
        "/api",
        "/mcp",
        "/_sf/hooks/mail-moved",
        "/_sf/realtime",
        "/__stackforge/host/run",
    ] {
        let (status, body) = request(&url, open, "POST", path, Some(&json!({})));
        assert_eq!(status, 404, "{path}: {body}");
        assert!(body.contains("Nothing is open"), "{path}: {body}");
    }
    let long = json!("x".repeat(1 << 20));
    let (status, body) = request(&url, open, "POST", "/notes", Some(&long));
    assert_eq!(status, 413, "{body}");
    // An admin limits it by day, or closes it: the members go on.
    let data = root.join("state/apps/notes/data");
    sf_host::set_quota(&data, "visits", Some(1)).unwrap();
    let (status, body) = request(&url, open, "GET", "/actor", None);
    assert_eq!(status, 429, "{body}");
    sf_host::set_quota(&data, "visits", Some(0)).unwrap();
    let (status, _) = request(&url, open, "GET", "/actor", None);
    assert_eq!(status, 404);
    get_json(&url, "notes.acme.test", "/pid");
    // An app that opens nothing has no public address.
    let (status, _) = request(&url, "tasks-public.acme.test", "GET", "/actor", None);
    assert_eq!(status, 404);
    handle.shutdown();
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn refuses_a_bad_configuration() {
    let (root, mut apps) = server_root("config", &["notes"]);
    apps.push(apps[0].clone());
    let config = ServeConfig {
        server: None,
        apps,
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: None,
        js_runtime: js_runtime(),
        policy: quick_policy(None),
        trust: None,
        install: None,
        sign_in: None,
    };
    let error = serve(config.clone(), |_| {}).err().unwrap();
    assert!(
        error.to_string().contains("two apps are named `notes`"),
        "{error}"
    );
    let mut bad = config;
    bad.apps.truncate(1);
    bad.apps[0].name = "Notes.app".into();
    assert!(serve(bad, |_| {}).is_err());
    std::fs::remove_dir_all(&root).unwrap();
}

/// The resident memory of a process, in KiB (Linux).
fn rss_kib(pid: &str) -> u64 {
    std::fs::read_to_string(format!("/proc/{pid}/status"))
        .unwrap_or_default()
        .lines()
        .find_map(|l| l.strip_prefix("VmRSS:"))
        .and_then(|v| v.trim().trim_end_matches("kB").trim().parse().ok())
        .unwrap_or(0)
}

/// The bench of P2-05: cold start of one app, then memory for 10 apps.
/// `cargo test --release -p sf-serve --test serve -- --ignored --nocapture bench`
#[test]
#[ignore = "a bench, run by hand"]
#[cfg(target_os = "linux")]
fn bench_cold_start_and_ten_apps() {
    let names: Vec<String> = (0..10).map(|i| format!("app{i}")).collect();
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    let (root, apps) = server_root("bench", &refs);
    let host_before = rss_kib("self");
    let (handle, _events) = start(&root, apps, None);
    let url = handle.url().to_owned();
    let host_idle = rss_kib("self");

    let mut cold = Vec::new();
    for name in &names {
        let host = format!("{name}.acme.test");
        let started = Instant::now();
        let _pid = get_json(&url, &host, "/pid");
        cold.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    let mut warm = Vec::new();
    for _ in 0..200 {
        let started = Instant::now();
        let _pid = get_json(&url, "app0.acme.test", "/pid");
        warm.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    warm.sort_by(f64::total_cmp);
    let host_busy = rss_kib("self");
    let apps_kib: Vec<u64> = names
        .iter()
        .map(|n| {
            let pid = get_json(&url, &format!("{n}.acme.test"), "/pid");
            rss_kib(&pid.to_string())
        })
        .collect();
    cold.sort_by(f64::total_cmp);
    let total_apps: u64 = apps_kib.iter().sum();
    println!(
        "cold start (first request, includes process start): median {:.0} ms, max {:.0} ms\n\
         slot start (spawn to listening): {:?} ms\n\
         warm request: median {:.2} ms, p99 {:.2} ms\n\
         host process: {} MiB before, {} MiB with 10 apps open and idle, {} MiB with 10 apps running\n\
         app processes: {} MiB in all, {} MiB each on average",
        cold[5],
        cold[9],
        handle
            .metrics()
            .iter()
            .map(|m| m.slot.last_start_ms)
            .collect::<Vec<_>>(),
        warm[100],
        warm[198],
        host_before / 1024,
        host_idle / 1024,
        host_busy / 1024,
        total_apps / 1024,
        total_apps / 1024 / 10,
    );
    handle.shutdown();
    std::fs::remove_dir_all(&root).unwrap();
}
