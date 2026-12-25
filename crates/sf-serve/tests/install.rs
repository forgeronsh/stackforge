//! Installed apps end to end: a server with the admin socket receives sealed bundles of
//! `tests/app`, serves the live version, keeps a version asking for more access waiting while
//! the old one serves, switches on approval with the data kept, and rolls back. Needs Bun on
//! the PATH (`scripts/setup`), or STACKFORGE_TEST_JS.

#![cfg(test)]
#![cfg(unix)]

use std::collections::{BTreeMap, BTreeSet};
use std::net::TcpStream;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::{Value, json};
use sf_install::Policy;
use sf_install::seal::{ed25519_spki, pre_auth_encoding};
use sf_serve::install::InstallConfig;
use sf_serve::serve::{AppConfig, ServeConfig, quick_policy, serve};

const KEY_ID: &str = "acme-root";

fn key() -> SigningKey {
    SigningKey::from_bytes(&[5u8; 32])
}

fn policy() -> Policy {
    let root = json!({
        "format": "stackforge.trust-root/1",
        "version": 1,
        "issuedAt": "2026-01-01T00:00:00Z",
        "expiresAt": "2099-01-01T00:00:00Z",
        "authorities": [{
            "id": KEY_ID,
            "role": "organization",
            "owner": "acme",
            "key": { "alg": "ed25519", "spki": ed25519_spki(&key().verifying_key()) },
            "validFrom": "2026-01-01T00:00:00Z"
        }],
        "logs": []
    });
    Policy {
        root: serde_json::from_value(root).unwrap(),
        revoked: BTreeSet::new(),
        stolen_since: std::collections::BTreeMap::new(),
        organization: "acme".into(),
        developer_mode: false,
        only_trusted: false,
        official_builds_only: false,
        instance: None,
        isolation: None,
    }
}

/// `tests/app` at `version`, with `permissions`, sealed by the organization's key, as a `.sfb`.
fn sealed(dir: &Path, version: &str, permissions: Value) -> Vec<u8> {
    sealed_with(dir, version, permissions, |_| {})
}

/// The same, with `after` changing the files once they are sealed.
fn sealed_with(
    dir: &Path,
    version: &str,
    permissions: Value,
    after: impl FnOnce(&mut sf_bundle::Files),
) -> Vec<u8> {
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut files = sf_bundle::read_dir(&crate_dir.join("tests/app")).unwrap();
    let mut manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    manifest["app"]["version"] = json!(version);
    manifest["permissions"] = permissions;
    files.insert(
        "manifest.json".into(),
        serde_json::to_vec(&manifest).unwrap(),
    );
    files.insert("assets/version.txt".into(), version.as_bytes().to_vec());
    files.remove("bundle.json");
    let listed: Vec<Value> = files
        .iter()
        .map(|(path, bytes)| json!({ "path": path, "size": bytes.len(), "digest": sf_bundle::sha256(bytes) }))
        .collect();
    let index = json!({
        "format": "stackforge.bundle/1",
        "kind": "app",
        "id": "local.notes",
        "version": version,
        "build": { "sdk": "0.1.0", "builder": "0.1.0", "sourceDateEpoch": 1797465600 },
        "requires": { "manifest": 4, "host-api": 1 },
        "entry": { "worker": "worker/index.js" },
        "files": listed
    });
    files.insert("bundle.json".into(), serde_json::to_vec(&index).unwrap());
    let digest = sf_bundle::digest(&index).unwrap();
    let statement = json!({
        "_type": "https://in-toto.io/Statement/v1",
        "subject": [{ "name": "bundle.json", "digest": { "sha256": digest.trim_start_matches("sha256:") } }],
        "predicateType": "https://github.com/forgeronsh/stackforge/attestation/release/v1",
        "predicate": {
            "app": { "id": "local.notes", "version": version },
            "distribution": "internal",
            "owner": { "kind": "organization", "handle": "acme" },
            "signedFor": "acme",
            "signer": { "identity": KEY_ID, "via": "workstation" },
            "manifest": { "digest": sf_bundle::sha256(&files["manifest.json"]), "permissions": sf_bundle::sha256(b"{}") },
            "grants": []
        }
    });
    let payload = serde_json::to_vec(&statement).unwrap();
    let sig = key().sign(&pre_auth_encoding("application/vnd.in-toto+json", &payload));
    let signature = json!({
        "format": "stackforge.signature/1",
        "subject": digest,
        "signatures": [{
            "role": "publisher",
            "mediaType": "application/vnd.dev.sigstore.bundle.v0.3+json",
            "verificationMaterial": { "publicKey": { "hint": KEY_ID }, "tlogEntries": [] },
            "dsseEnvelope": {
                "payload": STANDARD.encode(&payload),
                "payloadType": "application/vnd.in-toto+json",
                "signatures": [{ "sig": STANDARD.encode(sig.to_bytes()), "keyid": KEY_ID }]
            }
        }]
    });
    files.insert(
        "signature.json".into(),
        serde_json::to_vec(&signature).unwrap(),
    );
    after(&mut files);
    let out = dir.join(format!("{version}.sfb"));
    sf_bundle::pack(&files, &out).unwrap();
    std::fs::read(out).unwrap()
}

/// One HTTP request on a stream; the status and the body (not chunked: small answers).
fn exchange(stream: &mut dyn ReadWrite, head: &str, body: &[u8]) -> (u16, String) {
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(body).unwrap();
    let mut response = Vec::new();
    let _read = stream.read_to_end(&mut response);
    let response = String::from_utf8_lossy(&response).into_owned();
    let status = response
        .get(9..12)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let body = response
        .split_once("\r\n\r\n")
        .map(|(_, b)| b.to_owned())
        .unwrap_or_default();
    let body = if response
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        body.split("\r\n")
            .collect::<Vec<_>>()
            .chunks(2)
            .filter_map(|p| p.get(1).copied())
            .collect()
    } else {
        body
    };
    (status, body)
}

trait ReadWrite: std::io::Read + std::io::Write {}
impl<T: std::io::Read + std::io::Write> ReadWrite for T {}

fn admin(socket: &Path, method: &str, path: &str, content_type: &str, body: &[u8]) -> (u16, Value) {
    admin_as("none", socket, method, path, content_type, body)
}

fn admin_as(
    token: &str,
    socket: &Path,
    method: &str,
    path: &str,
    content_type: &str,
    body: &[u8],
) -> (u16, Value) {
    let mut stream = UnixStream::connect(socket).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(60)))
        .unwrap();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: admin\r\nAuthorization: Bearer {token}\r\nConnection: close\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    let (status, text) = exchange(&mut stream, &head, body);
    (
        status,
        serde_json::from_str(&text).unwrap_or(Value::String(text)),
    )
}

fn install(socket: &Path, sfb: &[u8]) -> (u16, Value) {
    install_as("none", socket, "notes", sfb)
}

fn install_as(token: &str, socket: &Path, app: &str, sfb: &[u8]) -> (u16, Value) {
    let boundary = "sfboundary7d1";
    let mut body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"bundle\"; filename=\"app.sfb\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(sfb);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    admin_as(
        token,
        socket,
        "POST",
        &format!("/v1/apps/{app}/installs"),
        &format!("multipart/form-data; boundary={boundary}"),
        &body,
    )
}

fn front(url: &str, method: &str, path: &str, body: &str) -> (u16, String) {
    let mut stream = TcpStream::connect(url.trim_start_matches("http://")).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .unwrap();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: notes.acme.test\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    exchange(&mut stream, &head, body.as_bytes())
}

/// The `bun` that proto installs looks for its version above the folder it runs in.
fn pin_runtime(root: &Path) {
    let pins = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.prototools");
    std::fs::copy(pins, root.join(".prototools")).unwrap();
}

#[test]
fn versions_arrive_through_the_admin_socket() {
    let root = std::env::temp_dir().join(format!("sf-serve-install-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    std::fs::create_dir_all(&root).unwrap();
    pin_runtime(&root);
    let socket = root.join("admin.sock");
    let config = ServeConfig {
        server: None,
        apps: vec![AppConfig {
            name: "notes".into(),
            bundle_dir: PathBuf::new(),
            secrets: BTreeMap::from([("NOTES_KEY".to_owned(), "k".to_owned())]),
            always_on: false,
        }],
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.test".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        sign_in: None,
        install: Some(InstallConfig {
            policy: policy(),
            admin_socket: Some(socket.clone()),
            admin_token: None,
        }),
    };
    let server = serve(config, |_| {}).expect("the server starts (is Bun on the PATH?)");
    let url = server.url().to_owned();

    // Nothing installed yet: the app's address answers, but there is no version behind it.
    let (status, _) = front(&url, "GET", "/notes", "");
    assert_ne!(status, 200);

    // A bundle altered after its seal is refused with its code.
    let altered = sealed_with(&root, "0.1.0", json!({}), |files| {
        files.insert("worker/index.js".into(), b"export default {}".to_vec());
    });
    let (status, body) = install(&socket, &altered);
    assert_eq!(status, 422, "{body}");
    assert_eq!(body["error"]["code"], "SF6003");

    let (status, body) = install(&socket, &sealed(&root, "0.1.0", json!({})));
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["outcome"], "live");
    assert_eq!(body["migrated"], json!(["20261217090000_notes"]));
    assert_eq!(front(&url, "GET", "/version.txt", "").1, "0.1.0");
    assert_eq!(front(&url, "POST", "/notes", r#"{"text":"kept"}"#).0, 200);

    // 0.2.0 asks for email.send: it waits, 0.1.0 keeps serving.
    let v2 = sealed(
        &root,
        "0.2.0",
        json!({ "email.send": { "level": "sensitive", "why": "Reminders." } }),
    );
    let (status, body) = install(&socket, &v2);
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["outcome"], "waiting-approval");
    assert_eq!(body["added"], json!(["email.send"]));
    assert_eq!(front(&url, "GET", "/version.txt", "").1, "0.1.0");

    let (status, body) = admin(
        &socket,
        "POST",
        "/v1/apps/notes/approve",
        "application/json",
        br#"{"by":"acct_admin"}"#,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["version"], "0.2.0");
    assert_eq!(front(&url, "GET", "/version.txt", "").1, "0.2.0");
    let (status, notes) = front(&url, "GET", "/notes", "");
    assert_eq!(status, 200);
    assert!(
        notes.contains("kept"),
        "the data stays across the switch: {notes}"
    );

    // Back to 0.1.0: same schema, no restore needed.
    let (status, body) = admin(
        &socket,
        "POST",
        "/v1/apps/notes/rollbacks",
        "application/json",
        br#"{"to":"0.1.0","restore":"none"}"#,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(front(&url, "GET", "/version.txt", "").1, "0.1.0");

    let (status, body) = admin(&socket, "GET", "/v1/apps/notes", "application/json", b"");
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"]["current"]["version"], "0.1.0");
    assert_eq!(body["state"]["kept"][0]["version"], "0.2.0");
    let actions: Vec<&str> = body["history"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|l| l["action"].as_str())
        .collect();
    assert_eq!(actions, ["live", "waiting-approval", "live", "rollback"]);

    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}

/// A server with the app `notes`, installed through `admin.sock` of `root`.
fn update_config(root: &Path, policy: sf_install::Policy) -> ServeConfig {
    ServeConfig {
        server: None,
        apps: vec![AppConfig {
            name: "notes".into(),
            bundle_dir: PathBuf::new(),
            secrets: BTreeMap::new(),
            always_on: false,
        }],
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.test".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        sign_in: None,
        install: Some(InstallConfig {
            policy,
            admin_socket: Some(root.join("admin.sock")),
            admin_token: None,
        }),
    }
}

/// Two workflows rest while the app is updated. The new code takes the path of one, which goes on
/// with it; the other ends with the version that had it, started again beside the live one.
#[test]
fn a_workflow_at_rest_ends_on_the_version_that_follows_it() {
    let root = std::env::temp_dir().join(format!("sf-serve-update-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    std::fs::create_dir_all(&root).unwrap();
    pin_runtime(&root);
    let socket = root.join("admin.sock");
    let config = update_config(&root, policy());
    let server = serve(config, |_| {}).expect("the server starts (is Bun on the PATH?)");
    let url = server.url().to_owned();
    let jobs = json!({ "jobs.background": { "level": "standard" } });
    let (status, body) = install(&socket, &sealed(&root, "0.1.0", jobs.clone()));
    assert_eq!(status, 200, "{body}");
    for name in ["follows", "changes"] {
        let run = json!({ "workflow": name, "rest": 4000 }).to_string();
        let (status, reply) = front(&url, "POST", "/run", &run);
        assert_eq!(status, 200, "{reply}");
        assert!(reply.contains("\"ok\":true"), "{reply}");
    }
    // Both rest before the update.
    std::thread::sleep(Duration::from_millis(1500));
    let (status, body) = install(&socket, &sealed(&root, "0.2.0", jobs));
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["outcome"], "live", "{body}");
    let mut notes = String::new();
    for _ in 0..100 {
        notes = front(&url, "GET", "/notes", "").1;
        if notes.contains("follows on") && notes.contains("changes on") {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(notes.contains("follows on 0.2.0"), "{notes}");
    assert!(notes.contains("changes on 0.1.0"), "{notes}");
    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}

/// The version a workflow needs was revoked while it rested: it fails, and says why.
#[test]
fn a_workflow_at_rest_does_not_go_on_with_a_revoked_version() {
    let root = std::env::temp_dir().join(format!("sf-serve-gone-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    std::fs::create_dir_all(&root).unwrap();
    pin_runtime(&root);
    let socket = root.join("admin.sock");
    let config = update_config(&root, trusting_forgeron());
    let told = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let heard = std::sync::Arc::clone(&told);
    let server = serve(config, move |event| {
        *heard.lock().unwrap() += &format!("{event:?}\n");
    })
    .unwrap();
    let url = server.url().to_owned();
    let jobs = json!({ "jobs.background": { "level": "standard" } });
    let (status, first) = install(&socket, &sealed(&root, "0.1.0", jobs.clone()));
    assert_eq!(status, 200, "{first}");
    let run = json!({ "workflow": "changes", "rest": 4000 }).to_string();
    assert_eq!(front(&url, "POST", "/run", &run).0, 200);
    std::thread::sleep(Duration::from_millis(1500));
    let (status, body) = install(&socket, &sealed(&root, "0.2.0", jobs));
    assert_eq!(status, 200, "{body}");
    let list = revocation_list(1, Some(&first["digest"])).to_string();
    let kind = "application/json";
    let (status, body) = admin(&socket, "POST", "/v1/revocations", kind, list.as_bytes());
    assert_eq!(status, 200, "{body}");
    let refused = || told.lock().unwrap().contains("was revoked");
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while !refused() {
        assert!(
            std::time::Instant::now() < deadline,
            "{}",
            told.lock().unwrap()
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    let notes = front(&url, "GET", "/notes", "").1;
    assert!(!notes.contains("changes on"), "{notes}");
    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}

/// A production server starts empty: an app comes, is updated under load and leaves, without a
/// restart, and every start finds what was installed.
#[test]
fn an_app_comes_and_goes_without_a_restart() {
    let root = std::env::temp_dir().join(format!("sf-serve-floor-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    std::fs::create_dir_all(&root).unwrap();
    pin_runtime(&root);
    let socket = root.join("admin.sock");
    let config = ServeConfig {
        server: Some(sf_serve::server::ServerConfig {
            instance: Some("inst_01JF0000000000000000000000".into()),
            ..Default::default()
        }),
        apps: Vec::new(),
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.test".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        sign_in: None,
        install: Some(InstallConfig {
            policy: policy(),
            admin_socket: Some(socket.clone()),
            admin_token: Some("t0ken".into()),
        }),
    };
    let server = serve(config.clone(), |_| {}).expect("the server starts empty");
    let url = server.url().to_owned();
    assert_eq!(front(&url, "GET", "/notes", "").0, 404);

    // The socket alone does not open the server: an app runs as the same user.
    let get = |token: &str, path: &str| admin_as(token, &socket, "GET", path, "text/plain", b"");
    assert_eq!(get("wrong", "/v1/apps").0, 401);
    assert_eq!(get("t0ken", "/v1/apps").1, json!({ "apps": [] }));
    let (_, report) = get("t0ken", "/v1/server");
    assert_eq!(report["instance"], "inst_01JF0000000000000000000000");

    // A refused first bundle leaves nothing behind.
    let altered = sealed_with(&root, "0.1.0", json!({}), |files| {
        files.insert("worker/index.js".into(), b"export default {}".to_vec());
    });
    assert_eq!(install_as("t0ken", &socket, "notes", &altered).0, 422);
    assert!(!root.join("state/apps/notes").exists());
    assert_eq!(front(&url, "GET", "/notes", "").0, 404);
    let v1 = sealed(&root, "0.1.0", json!({}));
    assert_eq!(install_as("t0ken", &socket, "mcp", &v1).0, 400);

    let (status, body) = install_as("t0ken", &socket, "notes", &v1);
    assert_eq!((status, &body["outcome"]), (200, &json!("live")), "{body}");
    assert_eq!(front(&url, "GET", "/version.txt", "").1, "0.1.0");
    let kept = front(&url, "POST", "/notes", r#"{"text":"kept"}"#);
    assert_eq!(kept.0, 200, "{}", kept.1);

    // Requests during an update wait for the new version: none fails.
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let load = {
        let (url, stop) = (url.clone(), std::sync::Arc::clone(&stop));
        std::thread::spawn(move || {
            let mut statuses = Vec::new();
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                statuses.push(front(&url, "GET", "/notes", "").0);
            }
            statuses
        })
    };
    let v2 = sealed(&root, "0.2.0", json!({}));
    let (status, body) = install_as("t0ken", &socket, "notes", &v2);
    assert_eq!(status, 200, "{body}");
    assert_eq!(front(&url, "GET", "/version.txt", "").1, "0.2.0");
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    let statuses = load.join().unwrap();
    assert!(statuses.iter().all(|s| *s == 200), "{statuses:?}");
    server.shutdown();

    let server = serve(config, |_| {}).expect("the server starts again");
    let url = server.url().to_owned();
    assert_eq!(front(&url, "GET", "/version.txt", "").1, "0.2.0");
    assert!(front(&url, "GET", "/notes", "").1.contains("kept"));
    let (status, body) = admin_as(
        "t0ken",
        &socket,
        "DELETE",
        "/v1/apps/notes",
        "text/plain",
        b"",
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(front(&url, "GET", "/notes", "").0, 404);
    let kept = PathBuf::from(body["kept"].as_str().unwrap());
    assert!(kept.join("data").is_dir());

    // It waits as long as asked, comes back with its data, and is erased when told.
    let on = |method: &str, path: &str| admin_as("t0ken", &socket, method, path, "text/plain", b"");
    let (_, waits) = on("GET", "/v1/removed");
    assert_eq!(waits["apps"][0]["until"], json!(null), "{waits}");
    let (status, body) = on("DELETE", "/v1/apps/notes?days=30");
    assert_eq!(status, 200, "{body}");
    let wait = body["until"].as_i64().unwrap() - body["at"].as_i64().unwrap();
    assert_eq!(wait, 30 * 86_400);
    let (status, body) = on("POST", "/v1/removed/notes");
    assert_eq!(status, 200, "{body}");
    assert!(front(&url, "GET", "/notes", "").1.contains("kept"));
    assert_eq!(on("POST", "/v1/removed/notes").0, 404);
    let (status, body) = on("DELETE", "/v1/apps/notes?days=0");
    assert_eq!((status, &body["outcome"]), (200, &json!("erased")));
    assert_eq!(on("GET", "/v1/removed").1, json!({ "apps": [] }));
    assert_eq!(on("DELETE", "/v1/apps/notes?days=0").0, 404);
    assert!(!kept.exists());
    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}

fn forgeron_key() -> SigningKey {
    SigningKey::from_bytes(&[25; 32])
}

/// Forgeron's signed list, which revokes the version `digest`.
fn revocation_list(sequence: u64, digest: Option<&Value>) -> Value {
    let entries: Vec<Value> = digest
    .iter()
    .map(|d| json!({ "kind": "bundle", "subject": d, "reason": "malware", "revokedAt": "2026-12-17T11:00:00Z" }))
    .collect();
    let kind = "application/vnd.stackforge.revocations+json";
    let payload = serde_json::to_vec(&json!({
        "format": "stackforge.revocations/1", "sequence": sequence, "entries": entries,
        "issuedAt": "2026-12-17T11:00:00Z", "nextUpdate": "2098-12-24T11:00:00Z",
    }))
    .unwrap();
    let sig = forgeron_key().sign(&pre_auth_encoding(kind, &payload));
    json!({
        "payloadType": kind, "payload": STANDARD.encode(&payload),
        "signatures": [{ "keyid": "forgeron-revocation-test", "sig": STANDARD.encode(sig.to_bytes()) }]
    })
}

/// The policy of a server that takes Forgeron's lists.
fn trusting_forgeron() -> sf_install::Policy {
    let mut trusted = policy();
    let mut root = serde_json::to_value(&trusted.root).unwrap();
    root["authorities"].as_array_mut().unwrap().push(json!({
        "id": "forgeron-revocation-test", "role": "revocation",
        "key": { "alg": "ed25519", "spki": ed25519_spki(&forgeron_key().verifying_key()) },
        "validFrom": "2026-01-01T00:00:00Z"
    }));
    trusted.root = serde_json::from_value(root).unwrap();
    trusted
}

/// Answers every request with what `list` holds, or 404.
fn forgeron(list: std::sync::Arc<std::sync::Mutex<Option<Value>>>) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1/revocations", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        use std::io::{Read as _, Write as _};
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut head = Vec::new();
            while !head.ends_with(b"\r\n\r\n") {
                let mut byte = [0];
                stream.read_exact(&mut byte).unwrap();
                head.extend(byte);
            }
            let (status, body) = match &*list.lock().unwrap() {
                Some(list) => ("200 OK", list.to_string()),
                None => ("404 Not Found", "{}".to_owned()),
            };
            write!(
                stream,
                "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    url
}

/// A server reads Forgeron's list by itself, flags the live version, tells the admins, and takes
/// the next list from its operator.
#[test]
fn a_server_learns_what_forgeron_revoked() {
    let list = revocation_list;
    let trusted = trusting_forgeron();

    let root = std::env::temp_dir().join(format!("sf-serve-revoked-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    std::fs::create_dir_all(&root).unwrap();
    pin_runtime(&root);
    let socket = root.join("admin.sock");
    let served = std::sync::Arc::new(std::sync::Mutex::new(None));
    let config = ServeConfig {
        server: Some(sf_serve::server::ServerConfig {
            revocations: Some(forgeron(std::sync::Arc::clone(&served))),
            ..Default::default()
        }),
        apps: Vec::new(),
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.test".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        sign_in: Some(sf_serve::sign_in::SignInConfig::default()),
        install: Some(InstallConfig {
            policy: trusted,
            admin_socket: Some(socket.clone()),
            admin_token: None,
        }),
    };
    let report = || admin(&socket, "GET", "/v1/server", "text/plain", b"").1["revocations"].clone();

    let server = serve(config.clone(), |_| {}).unwrap();
    {
        let members = server.org().unwrap().members();
        let ada = members.add_person("ada@acme.test", None, false, 0).unwrap();
        members.add_to_team("admin", &ada).unwrap();
        members.add_person("bob@acme.test", None, false, 0).unwrap();
    }
    let bundle = sealed(&root, "0.1.0", json!({}));
    let (status, live) = install(&socket, &bundle);
    assert_eq!(status, 200, "{live}");
    assert_eq!(report()["sequence"], 0);
    server.shutdown();

    // The list is read as the server starts.
    *served.lock().unwrap() = Some(list(1, Some(&live["digest"])));
    let server = serve(config, |_| {}).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while report()["sequence"] != 1 {
        assert!(std::time::Instant::now() < deadline, "{}", report());
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(
        report()["live"],
        json!([{ "app": "notes", "version": "0.1.0", "reason": "malware", "paused": false }])
    );
    // The mail leaves after the list is kept, so it may come a moment later.
    let told = || -> Vec<String> {
        std::fs::read_dir(root.join("state/outbox"))
            .into_iter()
            .flatten()
            .map(|mail| std::fs::read_to_string(mail.unwrap().path()).unwrap())
            .filter(|mail| mail.contains("Subject: Forgeron revoked an app you use"))
            .collect()
    };
    while told().is_empty() {
        assert!(std::time::Instant::now() < deadline, "no mail");
        std::thread::sleep(Duration::from_millis(50));
    }
    let mails = told();
    assert_eq!(mails.len(), 1, "{mails:?}");
    assert!(mails[0].contains("To: ada@acme.test"), "{mails:?}");

    // The next one comes by hand; an older one does not come back.
    let bring = |list: &Value| {
        let body = list.to_string();
        admin(
            &socket,
            "POST",
            "/v1/revocations",
            "application/json",
            body.as_bytes(),
        )
    };
    assert_eq!(
        bring(&list(2, Some(&live["digest"]))),
        (200, json!({ "sequence": 2, "flagged": [] }))
    );
    assert_eq!(bring(&list(1, None)).1["error"]["code"], "SF6010");
    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}

const REVOCATION: (&str, u8) = ("forgeron-revocation-test", 25);
const REVIEW: (&str, u8) = ("forgeron-review-test", 11);
const RELEASE: (&str, u8) = ("forgeron-release-test", 31);

/// `payload` signed by each of `keys`, as Forgeron does.
fn signed_by(kind: &str, payload: &Value, keys: &[(&str, u8)]) -> Value {
    let kind = format!("application/vnd.stackforge.{kind}+json");
    let bytes = serde_json::to_vec(payload).unwrap();
    let signatures: Vec<Value> = keys
        .iter()
        .map(|(id, seed)| {
            let sig = SigningKey::from_bytes(&[*seed; 32]).sign(&pre_auth_encoding(&kind, &bytes));
            json!({ "keyid": id, "sig": STANDARD.encode(sig.to_bytes()) })
        })
        .collect();
    json!({ "payloadType": kind, "payload": STANDARD.encode(&bytes), "signatures": signatures })
}

/// A paused app runs nothing and loses nothing, whoever paused it; Forgeron's order ends with
/// another version, its owner's with a word.
#[test]
fn a_paused_app_stops_and_keeps_its_data() {
    let mut trusted = policy();
    let mut trust_root = serde_json::to_value(&trusted.root).unwrap();
    for ((id, seed), role) in [
        (REVOCATION, "revocation"),
        (REVIEW, "review"),
        (RELEASE, "release-ca"),
    ] {
        let spki = ed25519_spki(&SigningKey::from_bytes(&[seed; 32]).verifying_key());
        trust_root["authorities"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id": id, "role": role, "key": { "alg": "ed25519", "spki": spki },
                "validFrom": "2026-01-01T00:00:00Z"
            }));
    }
    trusted.root = serde_json::from_value(trust_root).unwrap();
    let root = std::env::temp_dir().join(format!("sf-serve-paused-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    std::fs::create_dir_all(&root).unwrap();
    pin_runtime(&root);
    let socket = root.join("admin.sock");
    let config = ServeConfig {
        server: None,
        apps: Vec::new(),
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.test".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        sign_in: None,
        install: Some(InstallConfig {
            policy: trusted,
            admin_socket: Some(socket.clone()),
            admin_token: None,
        }),
    };
    // Sealed by Forgeron's builds too: an app of the Organization alone is its own business.
    let built = |version: &str| {
        sealed_with(&root, version, json!({}), |files| {
            let mut signature: Value = serde_json::from_slice(&files["signature.json"]).unwrap();
            let mut seal = signature["signatures"][0].clone();
            let payload = STANDARD
                .decode(seal["dsseEnvelope"]["payload"].as_str().unwrap())
                .unwrap();
            let sig = SigningKey::from_bytes(&[RELEASE.1; 32])
                .sign(&pre_auth_encoding("application/vnd.in-toto+json", &payload));
            seal["role"] = json!("build");
            seal["verificationMaterial"]["publicKey"]["hint"] = json!(RELEASE.0);
            seal["dsseEnvelope"]["signatures"] =
                json!([{ "sig": STANDARD.encode(sig.to_bytes()), "keyid": RELEASE.0 }]);
            signature["signatures"].as_array_mut().unwrap().push(seal);
            files.insert(
                "signature.json".into(),
                serde_json::to_vec(&signature).unwrap(),
            );
        })
    };
    let post = |path: &str, body: Value| {
        let body = body.to_string();
        admin(&socket, "POST", path, "application/json", body.as_bytes())
    };
    let pause = |body: Value| post("/v1/apps/notes/pause", body);

    let server = serve(config.clone(), |_| {}).unwrap();
    let url = server.url().to_owned();
    let (status, live) = install(&socket, &built("0.1.0"));
    assert_eq!(status, 200, "{live}");
    assert_eq!(front(&url, "POST", "/notes", r#"{"text":"kept"}"#).0, 200);
    assert_eq!(
        front(&url, "POST", "/run", r#"{"text":"late","in":1500}"#).0,
        200
    );

    // Its owner pauses it: pages, files, API and webhooks stop, and what was due waits.
    let (status, view) = pause(json!({ "paused": true, "message": "Back on Monday." }));
    assert_eq!(status, 200, "{view}");
    assert_eq!(view["paused"]["by"], "organization");
    let (status, said) = front(&url, "GET", "/notes", "");
    assert_eq!(status, 503);
    assert!(
        said.contains("UNAVAILABLE") && said.contains("Back on Monday."),
        "{said}"
    );
    assert_eq!(front(&url, "GET", "/version.txt", "").0, 503);
    assert_eq!(front(&url, "POST", "/_sf/hooks/mail-moved", "{}").0, 503);
    std::thread::sleep(Duration::from_secs(2));
    server.shutdown();

    // Still so after a restart, until its owner says otherwise.
    let server = serve(config, |_| {}).unwrap();
    let url = server.url().to_owned();
    assert_eq!(front(&url, "GET", "/notes", "").0, 503);
    let (status, view) = pause(json!({ "paused": false }));
    assert_eq!((status, &view["paused"]), (200, &Value::Null), "{view}");
    let (status, notes) = front(&url, "GET", "/notes", "");
    assert_eq!(status, 200, "{notes}");
    assert!(notes.contains("kept"), "{notes}");
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while !front(&url, "GET", "/notes", "").1.contains("late") {
        assert!(std::time::Instant::now() < deadline, "the timer never ran");
        std::thread::sleep(Duration::from_millis(50));
    }

    // Forgeron's order: the server stops it at once, and says it once.
    let order = |id: &str, reason: &str| {
        json!({
            "format": "stackforge.stop-order/1", "id": id, "app": "local.notes",
            "versions": [{ "version": "0.1.0", "digest": live["digest"] }],
            "reason": reason, "message": "It is being used against you.",
            "safeVersion": "0.1.1", "issuedAt": "2026-12-17T11:00:00Z"
        })
    };
    let list = |sequence: u64, stops: &[Value], keys: &[(&str, u8)]| {
        let stops: Vec<Value> = stops
            .iter()
            .map(|order| json!({ "order": signed_by("stop-order", order, keys) }))
            .collect();
        signed_by(
            "revocations",
            &json!({
                "format": "stackforge.revocations/1", "sequence": sequence, "entries": [],
                "issuedAt": "2026-12-17T11:00:00Z", "nextUpdate": "2098-12-24T11:00:00Z",
                "stops": stops,
            }),
            &[REVOCATION],
        )
    };
    let flaw = order("stop_01JFXAAAAAAAAAAAAAAAAAAAA1", "vulnerability");
    let (status, one) = post(
        "/v1/revocations",
        list(1, std::slice::from_ref(&flaw), &[REVOCATION]),
    );
    assert_eq!(
        (status, &one["flagged"]),
        (200, &json!([])),
        "one key: {one}"
    );
    assert_eq!(front(&url, "GET", "/notes", "").0, 200);
    let both = [REVOCATION, REVIEW];
    let (_, two) = post(
        "/v1/revocations",
        list(2, std::slice::from_ref(&flaw), &both),
    );
    let told = |reason: &str| json!([{ "app": "notes", "version": "0.1.0", "reason": reason, "paused": true }]);
    assert_eq!(two["flagged"], told("vulnerability"));
    assert_eq!(front(&url, "GET", "/notes", "").0, 503);

    // Its owner may run it for a while and say why, but not when it does harm.
    assert_eq!(
        pause(json!({ "paused": false })).1["error"]["code"],
        "SF6005"
    );
    let (status, view) = pause(json!({ "paused": false, "message": "Payroll day." }));
    assert_eq!(status, 200, "{view}");
    assert!(view["resumedUntil"].is_string(), "{view}");
    assert_eq!(front(&url, "GET", "/notes", "").0, 200);
    let harm = order("stop_01JFXAAAAAAAAAAAAAAAAAAAA2", "malware");
    let (_, three) = post("/v1/revocations", list(3, &[flaw, harm], &both));
    assert_eq!(three["flagged"][0]["paused"], true, "{three}");
    assert_eq!(front(&url, "GET", "/notes", "").0, 503);
    let refused = pause(json!({ "paused": false, "message": "Payroll day." }));
    assert_eq!(refused.0, 422, "{}", refused.1);

    // Another version runs at once, with the data; there is no way back.
    let (status, next) = install(&socket, &built("0.1.1"));
    assert_eq!(status, 200, "{next}");
    let (status, notes) = front(&url, "GET", "/notes", "");
    assert_eq!(status, 200, "{notes}");
    assert!(notes.contains("kept"), "{notes}");
    let back = post(
        "/v1/apps/notes/rollbacks",
        json!({ "to": "0.1.0", "restore": "none" }),
    );
    assert_eq!(back.1["error"]["code"], "SF6005", "{}", back.1);
    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}
