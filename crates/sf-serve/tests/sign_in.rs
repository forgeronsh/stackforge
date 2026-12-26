//! The sign-in of members on a server end to end (P2-13, C10): an invited person gets the mail,
//! joins, and one sign-in opens two apps, each with its own cookie and the person's levels; a
//! member signs in with a code by mail; signing out of one app closes them all. Needs Bun on the
//! PATH (`scripts/setup`), or STACKFORGE_TEST_JS.

#![cfg(test)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use sf_members::MachineChange;
use sf_serve::serve::{AppConfig, ServeConfig, quick_policy, serve};
use sf_serve::sign_in::{SignInConfig, members_of};
use sha2::{Digest as _, Sha256};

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

    /// The value a `Set-Cookie` gives to `name`.
    fn cookie(&self, name: &str) -> Option<String> {
        self.headers
            .iter()
            .filter(|(n, _)| n.eq_ignore_ascii_case("set-cookie"))
            .filter_map(|(_, v)| v.split(';').next()?.split_once('='))
            .find(|(n, _)| *n == name)
            .map(|(_, v)| v.to_owned())
    }
}

/// One request; `cookie` is sent as is, `form` as `application/x-www-form-urlencoded`.
fn request(url: &str, host: &str, method: &str, path: &str, cookie: &str, form: &str) -> Reply {
    request_with(url, host, method, path, cookie, form, "")
}

/// [`request`] with more header lines (`Name: value\r\n` each).
fn request_with(
    url: &str,
    host: &str,
    method: &str,
    path: &str,
    cookie: &str,
    form: &str,
    extra: &str,
) -> Reply {
    let address = url.trim_start_matches("http://");
    let mut stream = TcpStream::connect(address).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .unwrap();
    let cookie = if cookie.is_empty() {
        String::new()
    } else {
        format!("Cookie: {cookie}\r\n")
    };
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n{cookie}{extra}Content-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\n{form}",
        form.len()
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
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(n, v)| (n.trim().to_owned(), v.trim().to_owned()))
        .collect();
    let chunked = headers
        .iter()
        .any(|(n, v)| n.eq_ignore_ascii_case("transfer-encoding") && v.contains("chunked"));
    let body = if chunked {
        rest.split("\r\n")
            .collect::<Vec<_>>()
            .chunks(2)
            .filter_map(|pair| pair.get(1).copied())
            .collect()
    } else {
        rest.to_owned()
    };
    Reply {
        status,
        headers,
        body,
    }
}

/// `http://<host>:<port><path>` split into host and path.
fn split(location: &str) -> (String, String) {
    let rest = location.trim_start_matches("http://");
    let (host, path) = rest.split_once('/').unwrap();
    (host.to_owned(), format!("/{path}"))
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() {
                char::from(b).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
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

/// The text of the newest mail of the outbox sent to `to`.
fn last_mail(outbox: &Path, to: &str) -> String {
    let mut mails: Vec<(std::time::SystemTime, String)> = std::fs::read_dir(outbox)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| {
            (
                e.metadata().unwrap().modified().unwrap(),
                std::fs::read_to_string(e.path()).unwrap(),
            )
        })
        .filter(|(_, text)| text.contains(&format!("To: {to}")))
        .collect();
    mails.sort_by_key(|(at, _)| *at);
    let eml = mails.pop().map(|(_, text)| text).unwrap_or_default();
    // The text part is in base64.
    let encoded: String = eml
        .split("Content-Transfer-Encoding: base64\r\n\r\n")
        .nth(1)
        .or_else(|| eml.split("Content-Transfer-Encoding: base64\n\n").nth(1))
        .unwrap_or_default()
        .lines()
        .take_while(|l| !l.starts_with("--"))
        .collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .unwrap_or_default();
    String::from_utf8(bytes).unwrap_or_default()
}

/// Opens `app` at `path` with an Organization session: the handshake, then the app's cookie.
fn open_app(url: &str, sign_in: &str, org_cookie: &str, app: &str, path: &str) -> String {
    let start = request(
        url,
        sign_in,
        "GET",
        &format!("/?app={app}&return={}", encode(path)),
        &format!("__Host-sf_org={org_cookie}"),
        "",
    );
    assert_eq!(start.status, 303, "{}", start.body);
    let (host, handshake) = split(start.header("location").unwrap());
    assert!(host.starts_with(&format!("{app}.acme.localhost")));
    assert!(handshake.starts_with("/_sf/session?code="));
    let back = request(url, &host, "GET", &handshake, "", "");
    assert_eq!(back.status, 303);
    assert_eq!(back.header("location"), Some(path));
    let cookie = back.cookie("__Host-sf_session").unwrap();
    // The code works once.
    assert_eq!(request(url, &host, "GET", &handshake, "", "").status, 400);
    cookie
}

/// The folder of a server with two apps, `notes` and `tasks`, and how it starts.
fn acme(test: &str) -> (PathBuf, ServeConfig) {
    let root = std::env::temp_dir().join(format!("sf-{test}-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    std::fs::create_dir_all(&root).unwrap();
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let _pinned = std::fs::copy(
        crate_dir.join("../../.prototools"),
        root.join(".prototools"),
    )
    .is_ok();
    let apps = ["notes", "tasks"]
        .iter()
        .map(|name| {
            let bundle = root.join("bundles").join(name);
            copy_dir(&crate_dir.join("tests/app"), &bundle);
            AppConfig {
                name: (*name).to_owned(),
                bundle_dir: bundle,
                secrets: BTreeMap::from([("NOTES_KEY".to_owned(), "k".to_owned())]),
                always_on: false,
            }
        })
        .collect();
    let config = ServeConfig {
        server: None,
        apps,
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.localhost".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        install: None,
        sign_in: Some(SignInConfig {
            scheme: "http".into(),
            org_name: "Acme".into(),
            ..SignInConfig::default()
        }),
    };
    (root, config)
}

/// The same server, started.
fn org_server(name: &str) -> (PathBuf, sf_serve::serve::ServeHandle) {
    let (root, config) = acme(name);
    let server = serve(config, |_| {}).expect("the server starts (is Bun on the PATH?)");
    (root, server)
}

#[test]
fn members_sign_in_once_for_every_app_and_sign_out_of_all() {
    let (root, server) = org_server("sign-in");
    let url = server.url().to_owned();
    let port = url.rsplit(':').next().unwrap();
    let sign_in = format!("sign-in.acme.localhost:{port}");
    let notes = format!("notes.acme.localhost:{port}");
    let tasks = format!("tasks.acme.localhost:{port}");
    let outbox = root.join("state/outbox");
    let org = server.org().unwrap();

    // No session: the app sends the browser to sign in, and nothing of the app answers.
    let first = request(&url, &notes, "GET", "/actor?x=1", "", "");
    assert_eq!(first.status, 303);
    assert_eq!(
        first.header("location"),
        Some(format!("http://{sign_in}/?app=notes&return=/actor%3Fx%3D1").as_str())
    );
    assert_eq!(request(&url, &notes, "POST", "/actor", "", "").status, 401);

    // The page of an app cannot post the sign-in's forms.
    let from_app = format!("Origin: http://{notes}\r\nSec-Fetch-Site: same-site\r\n");
    let form = "email=ada%40acme.test";
    assert_eq!(
        request_with(&url, &sign_in, "POST", "/code", "", form, &from_app).status,
        403
    );

    // Ada is invited into a team: the mail holds the link.
    org.members().put_team("sales", "Sales").unwrap();
    let link = org.invite("ada@acme.test", &["sales"], None).unwrap();
    assert!(last_mail(&outbox, "ada@acme.test").contains(&link));
    let (_, invite_path) = split(&link);
    let token = invite_path.split_once("token=").unwrap().1.to_owned();
    assert_eq!(
        request(&url, &sign_in, "GET", &invite_path, "", "").status,
        200
    );
    let refused = request(
        &url,
        &sign_in,
        "POST",
        "/invite",
        "",
        &format!("token={token}&email=eve%40acme.test&name=Eve"),
    );
    assert!(refused.body.contains("cannot be accepted"));
    let joined = request(
        &url,
        &sign_in,
        "POST",
        "/invite",
        "",
        &format!("token={token}&email=ada%40acme.test&name=Ada+Lovelace"),
    );
    assert_eq!(joined.status, 200, "{}", joined.body);
    let org_cookie = joined.cookie("__Host-sf_org").unwrap();
    let cookie_line = joined
        .headers
        .iter()
        .find(|(n, v)| n.eq_ignore_ascii_case("set-cookie") && v.starts_with("__Host-sf_org"))
        .unwrap();
    assert!(cookie_line.1.contains("HttpOnly") && cookie_line.1.contains("Secure"));

    // One sign-in, two apps: each has its own cookie, and the app sees the person.
    let notes_cookie = open_app(&url, &sign_in, &org_cookie, "notes", "/actor");
    let tasks_cookie = open_app(&url, &sign_in, &org_cookie, "tasks", "/actor");
    assert_ne!(notes_cookie, tasks_cookie);
    let seen = request(
        &url,
        &notes,
        "GET",
        "/actor",
        &format!("__Host-sf_session={notes_cookie}; theme=dark"),
        "",
    );
    assert_eq!(seen.status, 200, "{}", seen.body);
    let actor: Value = serde_json::from_str(&seen.body).unwrap();
    assert!(actor["id"].as_str().unwrap().starts_with("per_"));
    assert_eq!(actor["name"], "Ada Lovelace");
    assert_eq!(actor["teams"], serde_json::json!(["sales"]));
    assert_eq!(actor["assurance"]["method"], "email_code");
    assert!(
        !actor["levels"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l == "admin"),
        "a member of sales is no admin: {actor}"
    );
    // An app's cookie opens no other app.
    let crossed = request(
        &url,
        &tasks,
        "GET",
        "/actor",
        &format!("__Host-sf_session={notes_cookie}"),
        "",
    );
    assert_eq!(crossed.status, 303);

    // Bob, an admin, signs in with a code by mail.
    let bob = org
        .members()
        .add_person("bob@acme.test", Some("Bob"), false, 0)
        .unwrap();
    org.members().add_to_team("admin", &bob).unwrap();
    let asked = request(
        &url,
        &sign_in,
        "POST",
        "/code",
        "",
        "email=bob%40acme.test&app=notes&return=%2Factor",
    );
    assert_eq!(asked.status, 200);
    // An unknown address gets the same page, and no mail.
    let unknown = request(
        &url,
        &sign_in,
        "POST",
        "/code",
        "",
        "email=nobody%40acme.test",
    );
    assert!(unknown.body.contains("a code is on its way"));
    let mail = last_mail(&outbox, "bob@acme.test");
    let code: String = mail
        .split("Your sign-in code: ")
        .nth(1)
        .unwrap()
        .chars()
        .take(6)
        .collect();
    let wrong = request(
        &url,
        &sign_in,
        "POST",
        "/verify",
        "",
        "email=bob%40acme.test&code=000000&app=notes&return=%2Factor",
    );
    assert!(wrong.body.contains("not valid"), "{}", wrong.body);
    let verified = request(
        &url,
        &sign_in,
        "POST",
        "/verify",
        "",
        &format!("email=bob%40acme.test&code={code}&app=notes&return=%2Factor"),
    );
    assert_eq!(verified.status, 303, "{}", verified.body);
    let (host, handshake) = split(verified.header("location").unwrap());
    let back = request(&url, &host, "GET", &handshake, "", "");
    let bob_cookie = back.cookie("__Host-sf_session").unwrap();
    let bob_actor: Value = serde_json::from_str(
        &request(
            &url,
            &notes,
            "GET",
            "/actor",
            &format!("__Host-sf_session={bob_cookie}"),
            "",
        )
        .body,
    )
    .unwrap();
    assert!(
        bob_actor["levels"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l == "admin")
    );

    // Ada signs out of notes: tasks lets her in no more.
    let out = request(
        &url,
        &notes,
        "GET",
        "/_sf/sign-out",
        &format!("__Host-sf_session={notes_cookie}"),
        "",
    );
    assert_eq!(out.status, 303);
    assert_eq!(out.cookie("__Host-sf_session").as_deref(), Some(""));
    let after = request(
        &url,
        &tasks,
        "GET",
        "/actor",
        &format!("__Host-sf_session={tasks_cookie}"),
        "",
    );
    assert_eq!(after.status, 303);
    // Bob's session is his own.
    assert_eq!(
        request(
            &url,
            &notes,
            "GET",
            "/actor",
            &format!("__Host-sf_session={bob_cookie}"),
            ""
        )
        .status,
        200
    );

    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root).is_ok();
}

#[test]
fn a_machine_calls_an_app_with_its_key_and_nothing_made_for_people() {
    let (root, server) = org_server("machines");
    let url = server.url().to_owned();
    let port = url.rsplit(':').next().unwrap();
    let notes = format!("notes.acme.localhost:{port}");
    let tasks = format!("tasks.acme.localhost:{port}");
    // As `stackforge machines` does, beside the server that runs.
    let beside = members_of(&root.join("state")).unwrap().unwrap();
    let change = |value: Value| {
        let change: MachineChange = serde_json::from_value(value).unwrap();
        beside.change_machine(&change, "", "cli", now()).unwrap()
    };
    let made = change(json!({
        "do": "create", "name": "nightly", "access": { "notes": ["read"] },
    }));
    let key = made.unwrap().key;
    let ask = |host: &str, method: &str, path: &str, key: &str| {
        let bearer = format!("Authorization: Bearer {key}\r\n");
        // A cookie beside the key counts for nothing.
        let cookie = "__Host-sf_session=stolen; theme=dark";
        request_with(&url, host, method, path, cookie, "", &bearer)
    };

    let seen = ask(&notes, "GET", "/actor", &key);
    assert_eq!(seen.status, 200, "{}", seen.body);
    let actor: Value = serde_json::from_str(&seen.body).unwrap();
    assert_eq!(actor["kind"], "machine");
    assert_eq!(actor["name"], "nightly");
    assert_eq!(actor["levels"], json!(["read"]));
    assert!(actor["machine"].as_str().unwrap().starts_with("mch_"));
    // An app built before machines would take an `id` for a person's.
    assert!(actor.get("id").is_none());
    let sent = ask(&notes, "GET", "/headers", &key).body;
    assert!(sent.contains("theme=dark"), "{sent}");
    assert!(!sent.contains("sfk_") && !sent.contains("stolen"), "{sent}");

    for path in [
        "/_sf/launcher",
        "/_sf/session?code=x",
        "/mcp",
        "/_sf/realtime",
    ] {
        assert_eq!(ask(&notes, "GET", path, &key).status, 404, "{path}");
    }
    let other = ask(&tasks, "GET", "/actor", &key);
    assert_eq!(other.status, 403);
    assert!(other.body.contains("nightly was not given this app"));
    let wrong = ask(&notes, "GET", "/actor", "sfk_wrong");
    assert_eq!(wrong.status, 401);
    assert_eq!(wrong.header("www-authenticate"), Some("Bearer"));

    change(json!({ "do": "stop", "name": "nightly" }));
    assert_eq!(ask(&notes, "GET", "/actor", &key).status, 401);
    change(json!({ "do": "start", "name": "nightly" }));
    assert_eq!(ask(&notes, "GET", "/actor", &key).status, 200);

    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root).is_ok();
}

/// Follows the redirects of a browser from `host` `path`, with the Organization cookie on the
/// sign-in site and the cookies each app sets: the statuses on the way, the last reply, and the
/// cookie the app ended with.
fn follow(
    url: &str,
    sign_in: &str,
    org_cookie: &str,
    host: &str,
    path: &str,
) -> (Vec<u16>, Reply, Option<String>) {
    let mut jar: BTreeMap<String, String> = BTreeMap::new();
    let (mut host, mut path) = (host.to_owned(), path.to_owned());
    let mut statuses = Vec::new();
    for _ in 0..6 {
        let cookie = if host == sign_in {
            format!("__Host-sf_org={org_cookie}")
        } else {
            jar.get(&host)
                .map(|c| format!("__Host-sf_session={c}"))
                .unwrap_or_default()
        };
        let reply = request(url, &host, "GET", &path, &cookie, "");
        statuses.push(reply.status);
        if let Some(c) = reply.cookie("__Host-sf_session") {
            jar.insert(host.clone(), c);
        }
        match reply.header("location").map(str::to_owned) {
            Some(location) if reply.status == 303 => {
                if location.starts_with("http://") {
                    (host, path) = split(&location);
                } else {
                    path = location;
                }
            }
            _ => {
                let kept = jar.get(&host).cloned();
                return (statuses, reply, kept);
            }
        }
    }
    panic!("too many redirects: {statuses:?}");
}

#[test]
fn the_hub_and_the_launcher_list_the_apps_of_each_member() {
    let root = std::env::temp_dir().join(format!("sf-hub-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    std::fs::create_dir_all(&root).unwrap();
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let _pinned = std::fs::copy(
        crate_dir.join("../../.prototools"),
        root.join(".prototools"),
    )
    .is_ok();
    let apps = [("notes", "Notes"), ("tasks", "Tasks"), ("hub", "Hub")]
        .iter()
        .map(|(label, name)| {
            let bundle = root.join("bundles").join(label);
            copy_dir(&crate_dir.join("tests/app"), &bundle);
            let manifest = bundle.join("manifest.json");
            let mut value: Value =
                serde_json::from_str(&std::fs::read_to_string(&manifest).unwrap()).unwrap();
            value["app"]["name"] = Value::from(*name);
            value["app"]["summary"] = Value::from(format!("The {name} of Acme."));
            value["app"]["icon"] = Value::from("assets/icon.svg");
            if *label == "notes" {
                value["connectors"]["crm"] = serde_json::json!({
                    "type": "oauth2", "mode": "delegated", "scopes": ["read"], "why": "Reads it.",
                });
            }
            std::fs::write(
                bundle.join("assets/icon.svg"),
                format!("<svg xmlns=\"http://www.w3.org/2000/svg\"><title>{name}</title></svg>"),
            )
            .unwrap();
            std::fs::write(&manifest, value.to_string()).unwrap();
            AppConfig {
                name: (*label).to_owned(),
                bundle_dir: bundle,
                secrets: BTreeMap::from([("NOTES_KEY".to_owned(), "k".to_owned())]),
                always_on: false,
            }
        })
        .collect();
    let config = ServeConfig {
        server: None,
        apps,
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.localhost".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        install: None,
        sign_in: Some(SignInConfig {
            scheme: "http".into(),
            org_name: "Acme".into(),
            ..SignInConfig::default()
        }),
    };
    let server = serve(config, |_| {}).expect("the server starts (is Bun on the PATH?)");
    let url = server.url().to_owned();
    let port = url.rsplit(':').next().unwrap();
    let sign_in = format!("sign-in.acme.localhost:{port}");
    let hub = format!("hub.acme.localhost:{port}");
    let notes = format!("notes.acme.localhost:{port}");
    let org = server.org().unwrap();

    // The test apps declare no profile: only admins get them. Sales gets Notes, everyone the hub.
    org.members().put_team("sales", "Sales").unwrap();
    let grant = |app: &str, subject: &str| {
        org.members()
            .set_app_grant(
                app,
                &sf_core::access::Subject::parse(subject).unwrap(),
                &sf_core::access::Grant::All,
            )
            .unwrap();
    };
    grant("notes", "team:sales");
    grant("hub", "everyone");
    let ada = org
        .members()
        .add_person("ada@acme.test", Some("Ada"), false, 0)
        .unwrap();
    org.members().add_to_team("sales", &ada).unwrap();
    let bob = org
        .members()
        .add_person("bob@acme.test", Some("Bob"), false, 0)
        .unwrap();
    org.members().add_to_team("admin", &bob).unwrap();
    let names = |person: &str| -> Vec<String> {
        org.launcher_apps(person)
            .into_iter()
            .map(|a| a.name)
            .collect()
    };
    assert_eq!(names(&ada), ["Notes"]);
    assert_eq!(names(&bob), ["Notes", "Tasks"]);

    // The sign-in's forms end in a redirect to an app: its policy lets them go there.
    let form = request(&url, &sign_in, "GET", "/?app=hub&return=%2F", "", "");
    assert!(
        form.header("content-security-policy")
            .unwrap()
            .contains(&format!(
                "form-action 'self' http://*.acme.localhost:{port}"
            )),
        "{:?}",
        form.headers
    );

    // Without a session, the bar's data is refused, not redirected.
    let signed_out = request(&url, &notes, "GET", "/_sf/launcher", "", "");
    assert_eq!(signed_out.status, 401);

    // Ada signs in once, and opens the hub: no form on the way.
    let (_, org_token) = org
        .members()
        .start_session(&ada, sf_core::access::Method::EmailCode, now())
        .unwrap();
    let (statuses, home, hub_cookie) = follow(&url, &sign_in, &org_token, &hub, "/");
    assert_eq!(statuses, [303, 303, 303, 200], "{}", home.body);
    let hub_cookie = hub_cookie.unwrap();
    let launcher = request(
        &url,
        &hub,
        "GET",
        "/_sf/launcher",
        &format!("__Host-sf_session={hub_cookie}"),
        "",
    );
    assert_eq!(launcher.status, 200, "{}", launcher.body);
    let data: Value = serde_json::from_str(&launcher.body).unwrap();
    assert_eq!(data["organization"]["name"], "Acme");
    assert_eq!(data["person"]["name"], "Ada");
    assert_eq!(data["person"]["teams"][0]["name"], "Sales");
    assert_eq!(data["current"], "hub");
    assert_eq!(data["hub"], format!("http://{hub}/"));
    let listed: Vec<&str> = data["apps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["name"].as_str().unwrap())
        .collect();
    assert_eq!(listed, ["Notes"]);
    assert_eq!(data["apps"][0]["url"], format!("http://{notes}/"));
    assert_eq!(data["apps"][0]["summary"], "The Notes of Acme.");
    assert_eq!(data["apps"][0]["icon"], "/_sf/icons/notes");
    assert_eq!(
        data["mcp"]["url"],
        format!("http://mcp.acme.localhost:{port}/mcp")
    );
    assert_eq!(data["mcp"]["name"], "acme");

    // The marks of the apps she may open come from the address she is on; no other.
    let mark = request(
        &url,
        &hub,
        "GET",
        "/_sf/icons/notes",
        &format!("__Host-sf_session={hub_cookie}"),
        "",
    );
    assert_eq!(mark.status, 200);
    assert_eq!(mark.header("content-type"), Some("image/svg+xml"));
    assert!(mark.body.contains("<title>Notes</title>"));
    for other in ["tasks", "nowhere", "../notes"] {
        let hidden = request(
            &url,
            &hub,
            "GET",
            &format!("/_sf/icons/{other}"),
            &format!("__Host-sf_session={hub_cookie}"),
            "",
        );
        assert_eq!(hidden.status, 404, "{other}");
    }

    // The launcher opens Notes: redirects only, and Notes reads the same list with its cookie.
    let (statuses, page, notes_cookie) = follow(&url, &sign_in, &org_token, &notes, "/actor");
    assert_eq!(statuses, [303, 303, 303, 200], "{}", page.body);
    let actor: Value = serde_json::from_str(&page.body).unwrap();
    assert_eq!(actor["id"], ada.as_str());
    let notes_session = format!("__Host-sf_session={}", notes_cookie.unwrap());
    let in_notes = request(&url, &notes, "GET", "/_sf/launcher", &notes_session, "");
    let in_notes: Value = serde_json::from_str(&in_notes.body).unwrap();
    assert_eq!(in_notes["current"], "notes");
    assert_eq!(in_notes["apps"], data["apps"]);

    // Tasks was not given to her teams: its pages say so, and lead back to the hub.
    let tasks = format!("tasks.acme.localhost:{port}");
    let (_, _, tasks_cookie) = follow(&url, &sign_in, &org_token, &tasks, "/data");
    let refused = request_with(
        &url,
        &tasks,
        "GET",
        "/",
        &format!("__Host-sf_session={}", tasks_cookie.unwrap()),
        "",
        "Sec-Fetch-Mode: navigate\r\nAccept: text/html\r\n",
    );
    assert_eq!(refused.status, 403, "{}", refused.body);
    assert!(refused.body.contains("No access to Tasks"));
    assert!(refused.body.contains(&format!("href=\"http://{hub}/\"")));
    assert!(!org.opens(&ada, "tasks") && org.opens(&ada, "notes"));

    // Notes tells Ada something: it waits in her inbox, which every address of hers reads.
    let hub_session = format!("__Host-sf_session={hub_cookie}");
    let notify = |person: &str, title: &str| -> Value {
        let args = serde_json::json!({ "person": person, "title": title, "link": "/n/1", "by": bob, "tag": "n" });
        let sent = request(
            &url,
            &notes,
            "POST",
            "/notify",
            &notes_session,
            &args.to_string(),
        );
        serde_json::from_str(&sent.body).unwrap()
    };
    let inbox = |query: &str| -> Value {
        let path = format!("/_sf/notifications{query}");
        let reply = request(&url, &hub, "GET", &path, &hub_session, "");
        assert_eq!(reply.status, 200, "{}", reply.body);
        serde_json::from_str(&reply.body).unwrap()
    };
    assert_eq!(notify(&ada, "First")["result"]["status"], "delivered");
    assert_eq!(notify(&ada, "Second")["ok"], true);
    assert_eq!(notify(&bob, "For Bob")["ok"], true);
    let ghost = notify("per_0123456789ABCDEFGHJKMNPQRS", "Nobody");
    assert_eq!(ghost["error"]["kind"], "precondition_failed", "{ghost}");
    let page = inbox("");
    assert_eq!(page["unread"], 2);
    assert_eq!(page["notifications"][0]["title"], "Second");
    assert_eq!(page["notifications"][1]["title"], "First");
    assert_eq!(
        page["notifications"][0]["url"],
        format!("http://{notes}/n/1")
    );
    assert_eq!(page["notifications"][0]["appName"], "Notes");
    assert_eq!(
        page["notifications"][0]["by"],
        serde_json::json!({ "id": bob, "name": "Bob" })
    );
    assert_eq!(page["notifications"][0]["tag"], "n");
    let second = page["notifications"][0]["id"].as_str().unwrap();
    assert_eq!(
        inbox(&format!("?before={second}"))["notifications"][0]["title"],
        "First"
    );
    let mark = |what: &str, header: &str| {
        let path = format!("/_sf/notifications/{what}");
        request_with(&url, &hub, "POST", &path, &hub_session, "", header).status
    };
    let from_page = "x-stackforge-request: 1\r\n";
    assert_eq!(mark(&format!("{second}/read"), ""), 403);
    assert_eq!(mark(&format!("{second}/read"), from_page), 200);
    assert_eq!(inbox("")["unread"], 1);
    assert_eq!(mark(&format!("{second}/unread"), from_page), 200);
    assert_eq!(inbox("")["unread"], 2);
    assert_eq!(mark(&format!("{second}/read"), from_page), 200);
    let bobs = org
        .members()
        .inbox(&bob, &["notes".to_owned()], None)
        .unwrap();
    let theirs = bobs.notices[0].id;
    assert_eq!(mark(&format!("{theirs}/read"), from_page), 404);
    assert_eq!(mark("read-all", from_page), 200);
    assert_eq!(inbox("")["unread"], 0);
    // She wants no mail beside what Notes tells her; Tasks is not hers to choose for.
    assert_eq!(mark("mail/never?app=notes", ""), 403);
    assert_eq!(mark("mail/never?app=notes", from_page), 200);
    assert_eq!(mark("mail/now?app=notes&message=note.late", from_page), 200);
    assert_eq!(mark("mail/never?app=tasks", from_page), 404);
    assert_eq!(mark("mail/later?app=notes", from_page), 404);
    let choices = inbox("/mail");
    assert_eq!(choices["choices"][0]["mail"], "never");
    assert_eq!(choices["choices"][1]["message"], "note.late");
    assert_eq!(choices["choices"][1]["imposed"], false);
    assert_eq!(mark("mail/default?app=notes", from_page), 200);
    assert_eq!(inbox("/mail")["choices"].as_array().unwrap().len(), 1);
    let nobody = request(&url, &hub, "GET", "/_sf/notifications", "", "");
    assert_eq!(nobody.status, 401);

    // She adds the browser she is in, on the sign-in site; signed out, she signs in first.
    let way = request(
        &url,
        &notes,
        "GET",
        "/_sf/notifications/add-device?return=%2Fn%2F1",
        &notes_session,
        "",
    );
    assert_eq!(way.status, 303);
    let (host, push_page) = split(way.header("location").unwrap());
    assert_eq!(host, sign_in);
    let form = request(&url, &sign_in, "GET", &push_page, "", "");
    assert!(form.body.contains("type=\"email\""), "{}", form.body);
    let org_session = format!("__Host-sf_org={org_token}");
    let asked = request(&url, &sign_in, "GET", &push_page, &org_session, "");
    assert_eq!(asked.status, 200);
    assert!(asked.body.contains("Back to Notes"), "{}", asked.body);
    let policy = asked.header("content-security-policy").unwrap();
    assert!(policy.contains("script-src 'sha256-"), "{policy}");
    let worker = request(&url, &sign_in, "GET", "/_sf/push/sw.js", "", "");
    assert_eq!(
        worker.header("content-type"),
        Some("text/javascript; charset=utf-8")
    );
    let add = |cookie: &str, endpoint: &str| {
        // The example of RFC 8291.
        let sixteen = "BTBZMqHH6r4Tts7J_aSIgg";
        let keys = serde_json::json!({
            "endpoint": endpoint,
            "p256dh": "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
            "auth": sixteen,
        });
        let path = "/_sf/push/devices";
        request(&url, &sign_in, "POST", path, cookie, &keys.to_string())
    };
    let service = "https://fcm.googleapis.com/fcm/send/abc";
    assert_eq!(add("", service).status, 401);
    assert_eq!(add(&org_session, "https://10.0.0.1/abc").status, 400);
    let added = add(&org_session, service);
    assert_eq!(added.status, 200, "{}", added.body);
    let device = added.cookie("__Host-sf_device").unwrap();
    assert_eq!(inbox("/devices")["devices"][0]["id"], device.as_str());

    // What Notes pushes waits for a minute; a click on it opens the page it leads to.
    let args = serde_json::json!({
        "person": ada, "title": "Third", "link": "/n/3", "push": { "title": "Third" },
    });
    let sent = request(
        &url,
        &notes,
        "POST",
        "/notify",
        &notes_session,
        &args.to_string(),
    );
    assert!(sent.body.contains("delivered"), "{}", sent.body);
    assert!(org.members().next_push().unwrap().is_some());
    let third = inbox("")["notifications"][0]["id"].clone();
    let open = format!("/_sf/push/open/{}", third.as_str().unwrap());
    let opened = request(&url, &sign_in, "GET", &open, &org_session, "");
    assert_eq!(
        opened.header("location"),
        Some(format!("http://{notes}/n/3").as_str())
    );
    assert_eq!(inbox("")["unread"], 0);
    let other = request(
        &url,
        &sign_in,
        "GET",
        "/_sf/push/open/999",
        &org_session,
        "",
    );
    assert_eq!(other.status, 404);
    assert_eq!(mark("push/off?app=notes", from_page), 200);
    assert_eq!(mark("push/never?app=notes", from_page), 404);
    assert_eq!(inbox("/push")["choices"][0]["push"], "off");
    assert_eq!(mark(&format!("devices/{device}/hide"), from_page), 200);
    assert_eq!(inbox("/devices")["devices"][0]["hidden"], true);
    assert_eq!(mark(&format!("devices/{device}/delete"), from_page), 200);
    assert_eq!(mark(&format!("devices/{device}/delete"), from_page), 404);

    // Ada connects an account of hers to Notes, and nobody else can end what she started.
    let service = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", service.local_addr().unwrap());
    let connection = serde_json::json!({
        "url": origin,
        "auth": {
            "kind": "oauth2", "authorize_url": format!("{origin}/authorize"),
            "token_url": format!("{origin}/token"), "client_id": "c", "client_secret": "s",
        },
    });
    org.vault()
        .unwrap()
        .set(
            "notes",
            None,
            "connector/crm",
            &connection.to_string(),
            &ada,
        )
        .unwrap();
    let served = std::thread::spawn(move || {
        let (mut stream, _) = service.accept().unwrap();
        let mut got = String::new();
        let mut buffer = [0_u8; 2048];
        while !got.contains("client_secret=s") {
            let read = stream.read(&mut buffer).unwrap();
            assert!(read > 0, "{got}");
            got.push_str(std::str::from_utf8(&buffer[..read]).unwrap());
        }
        let body = r#"{"access_token":"a-1"}"#;
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        got
    });
    let connected = || {
        let account = request(&url, &hub, "GET", "/_sf/account", &hub_session, "");
        let account: Value = serde_json::from_str(&account.body).unwrap();
        assert!(!account.to_string().contains("a-1"));
        account["connections"].clone()
    };
    assert_eq!(connected()[0]["app"], "notes");
    assert_eq!(connected()[0]["connected"], false);
    let (_, _, notes_cookie) = follow(&url, &sign_in, &org_token, &notes, "/");
    let notes_cookie = format!("__Host-sf_session={}", notes_cookie.unwrap());
    let start = |cookie: &str| {
        let path = "/_sf/connect/crm?return=/crm";
        let away = request(&url, &notes, "GET", path, cookie, "");
        away.header("location").unwrap().to_owned()
    };
    assert!(start("").starts_with(&format!("http://{sign_in}/?app=notes")));
    let away = start(&notes_cookie);
    assert!(away.starts_with(&format!("{origin}/authorize?")), "{away}");
    let come_back = |away: &str, cookie: &str| {
        let state = away.split('&').find(|p| p.starts_with("state=")).unwrap();
        let path = format!("/_sf/connect/callback?code=c&{state}");
        request(&url, &sign_in, "GET", &path, cookie, "")
    };
    assert_eq!(come_back(&away, "").status, 400);
    let cookie = format!("__Host-sf_org={org_token}");
    let back = come_back(&start(&notes_cookie), &cookie);
    let home = format!("http://{notes}/crm");
    assert_eq!(
        back.header("location"),
        Some(home.as_str()),
        "{}",
        back.body
    );
    assert!(served.join().unwrap().contains("code_verifier="));
    assert_eq!(connected()[0]["connected"], true);
    let path = "/_sf/account/connections/notes/crm/delete";
    let deleted = request_with(&url, &hub, "POST", path, &hub_session, "", from_page);
    assert_eq!(deleted.status, 200);
    assert_eq!(connected()[0]["connected"], false);

    // Bob asks Ada for a yes in Notes: she finds it from the hub, and answers there.
    let (_, bob_token) = org
        .members()
        .start_session(&bob, sf_core::access::Method::EmailCode, now())
        .unwrap();
    let (_, _, bob_cookie) = follow(&url, &sign_in, &bob_token, &notes, "/actor");
    let bob_session = format!("__Host-sf_session={}", bob_cookie.unwrap());
    let ask = serde_json::json!({ "ask": {
        "title": "Buy a desk", "show": { "Amount": "420 EUR" }, "link": "/spend/1",
        "to": [{ "person": ada }, { "person": bob }],
    } });
    let asked = request(&url, &notes, "POST", "/run", &bob_session, &ask.to_string());
    assert_eq!(asked.status, 200, "{}", asked.body);
    let waiting = |host: &str, session: &str| -> Vec<Value> {
        let reply = request(&url, host, "GET", "/_sf/waiting", session, "");
        assert_eq!(reply.status, 200, "{}", reply.body);
        let body: Value = serde_json::from_str(&reply.body).unwrap();
        body["waiting"].as_array().unwrap().clone()
    };
    let mut found = Vec::new();
    for _ in 0..100 {
        found = waiting(&hub, &hub_session);
        if !found.is_empty() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let one = found.first().expect("the approval waits for Ada");
    assert_eq!(one["app"], "notes");
    assert_eq!(one["title"], "Buy a desk");
    assert_eq!(one["show"]["Amount"], "420 EUR");
    assert_eq!(one["url"], format!("http://{notes}/spend/1"));
    assert_eq!(one["by"], serde_json::json!({ "id": bob, "name": "Bob" }));
    assert_eq!(
        (&one["need"], &one["approved"], &one["until"]),
        (&Value::from(1), &Value::from(0), &Value::Null)
    );
    assert!(waiting(&notes, &bob_session).is_empty(), "he asked for it");
    let answer = |host: &str, session: &str, app: &str, header: &str| {
        let body = serde_json::json!({ "run": one["run"], "step": one["step"], "approved": true });
        let path = format!("/_sf/waiting/{app}");
        request_with(
            &url,
            host,
            "POST",
            &path,
            session,
            &body.to_string(),
            header,
        )
    };
    assert_eq!(answer(&hub, &hub_session, "notes", "").status, 403);
    assert_eq!(answer(&hub, &hub_session, "tasks", from_page).status, 404);
    assert_eq!(answer(&notes, &bob_session, "notes", from_page).status, 403);
    let said = answer(&hub, &hub_session, "notes", from_page);
    assert_eq!(said.status, 200, "{}", said.body);
    let said: Value = serde_json::from_str(&said.body).unwrap();
    assert_eq!(said["status"], "approved");
    assert_eq!(answer(&hub, &hub_session, "notes", from_page).status, 409);
    assert!(waiting(&hub, &hub_session).is_empty());

    // The account, on the hub only: Ada sees her sessions and signs the other one out.
    let (_phone, _) = org
        .members()
        .start_session(&ada, sf_core::access::Method::EmailCode, now() + 1)
        .unwrap();
    let account = request(&url, &hub, "GET", "/_sf/account", &hub_session, "");
    assert_eq!(account.status, 200);
    let account: Value = serde_json::from_str(&account.body).unwrap();
    let sessions = account["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 2);
    let current = sessions.iter().find(|s| s["current"] == true).unwrap();
    assert_eq!(
        current["apps"],
        serde_json::json!(["Hub", "Notes", "Tasks"])
    );
    let refused = request(
        &url,
        &hub,
        "POST",
        "/_sf/account/sign-out-others",
        &hub_session,
        "",
    );
    assert_eq!(refused.status, 403);
    let current_id = current["id"].as_str().unwrap();
    let own = request_with(
        &url,
        &hub,
        "POST",
        &format!("/_sf/account/sessions/{current_id}/sign-out"),
        &hub_session,
        "",
        "x-stackforge-request: 1\r\n",
    );
    assert_eq!(own.status, 404, "the session in use signs out from the bar");
    let others = request_with(
        &url,
        &hub,
        "POST",
        "/_sf/account/sign-out-others",
        &hub_session,
        "",
        "x-stackforge-request: 1\r\n",
    );
    assert_eq!(others.status, 200, "{}", others.body);
    assert_eq!(org.members().sessions_of(&ada, now()).unwrap().len(), 1);
    // No account sends text messages here: a phone cannot be proved, and nothing is kept.
    let phone = |path: &str, body: &str| {
        let path = format!("/_sf/account/phone{path}");
        let answer = request_with(
            &url,
            &hub,
            "POST",
            &path,
            &hub_session,
            body,
            "x-stackforge-request: 1\r\n",
        );
        let said: Value = serde_json::from_str(&answer.body).unwrap();
        (answer.status, said["error"]["code"].clone())
    };
    let number = r#"{"phone":"+33612345678"}"#;
    assert_eq!(phone("", number), (400, Value::from("NOT_CONNECTED")));
    assert_eq!(phone("", r#"{"phone":"0612345678"}"#).1, "BAD_REQUEST");
    assert_eq!(phone("/prove", r#"{"code":"123456"}"#).1, "WRONG_CODE");
    assert_eq!(phone("/delete", "").0, 200);
    let elsewhere = request(&url, &notes, "GET", "/_sf/account", "", "");
    assert_eq!(elsewhere.status, 401);

    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root).is_ok();
}

fn now() -> i64 {
    i64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs(),
    )
    .unwrap()
}

/// The first file of this name under `folder`.
fn find(folder: &Path, name: &str) -> Option<PathBuf> {
    let entries: Vec<_> = std::fs::read_dir(folder).ok()?.flatten().collect();
    entries
        .iter()
        .map(std::fs::DirEntry::path)
        .find_map(|path| {
            if path.is_dir() {
                find(&path, name)
            } else {
                path.ends_with(name).then_some(path)
            }
        })
}

#[test]
fn a_guest_signs_in_at_the_public_address_with_a_code() {
    let (root, config) = acme("guests");
    let file = root.join("bundles/notes/manifest.json");
    let mut manifest: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    manifest["guests"] = serde_json::json!({ "signUp": "open", "keep": "12 months" });
    manifest["permissions"]["guests.sign-in"] =
        serde_json::json!({ "level": "sensitive", "targets": ["/actor", "site.mine"] });
    manifest["permissions"]["public.expose"] =
        serde_json::json!({ "level": "sensitive", "targets": ["/chat", "/help", "embed:/chat"] });
    std::fs::write(&file, manifest.to_string()).unwrap();
    let server = serve(config, |_| {}).expect("the server starts (is Bun on the PATH?)");
    let url = server.url().to_owned();
    let port = url.rsplit(':').next().unwrap();
    let notes = format!("notes-public.acme.localhost:{port}");
    let get = |path: &str, cookie: &str| request(&url, &notes, "GET", path, cookie, "");
    let post = |path: &str, form: &str| request(&url, &notes, "POST", path, "", form);

    // A page of the guests leads to the sign-in, then back.
    let first = get("/actor?x=1", "");
    assert_eq!(first.status, 303);
    let to = first.header("location").unwrap();
    assert_eq!(to, "/_sf/guest?return=/actor%3Fx%3D1");
    let form = get(to, "");
    assert!(form.body.contains("value=\"/actor?x=1\""), "{}", form.body);

    // Another site's page posts nothing there.
    let elsewhere = "Origin: http://evil.test\r\nSec-Fetch-Site: cross-site\r\n";
    let email = "email=bob%40example.com&return=%2Factor%3Fx%3D1";
    let refused = request_with(
        &url,
        &notes,
        "POST",
        "/_sf/guest/code",
        "",
        email,
        elsewhere,
    );
    assert_eq!(refused.status, 403);

    assert_eq!(post("/_sf/guest/code", email).status, 200);
    // The code leaves once the answer did.
    let outbox = root.join("state/outbox");
    let code = (0..100)
        .find_map(|_| {
            std::thread::sleep(Duration::from_millis(20));
            let mail = outbox
                .exists()
                .then(|| last_mail(&outbox, "bob@example.com"))?;
            let (_, rest) = mail
                .split_once("Notes: ")
                .or_else(|| mail.split_once(": "))?;
            rest.get(..6).map(str::to_owned)
        })
        .expect("a mail with the code");
    let wrong = post("/_sf/guest/verify", &format!("{email}&code=x"));
    assert_eq!(wrong.status, 400);
    assert_eq!(wrong.cookie("__Host-sf_guest"), None);
    let opened = post("/_sf/guest/verify", &format!("{email}&code={code}"));
    assert_eq!(opened.status, 303, "{}", opened.body);
    assert_eq!(opened.header("location"), Some("/actor?x=1"));
    let session = opened.cookie("__Host-sf_guest").unwrap();
    let session = format!("__Host-sf_guest={session}");

    let seen = get("/actor", &session);
    assert_eq!(seen.status, 200, "{:?} {}", seen.headers, seen.body);
    let actor: Value = serde_json::from_str(&seen.body).unwrap();
    assert_eq!(actor["kind"], "guest");
    assert!(actor["id"].as_str().unwrap().starts_with("gst_"), "{actor}");

    // The sites an admin lists show the pages declared for it, and the sign-in, in a frame.
    let document = root.join("bundles/notes/assets/_sf/public/index.html");
    std::fs::create_dir_all(document.parent().unwrap()).unwrap();
    std::fs::write(&document, "<html></html>").unwrap();
    let ancestors = |path: &str| {
        let policy = get(path, "")
            .header("content-security-policy")
            .unwrap()
            .to_owned();
        let at = policy.find("frame-ancestors").unwrap();
        policy[at..].to_owned()
    };
    assert_eq!(ancestors("/chat"), "frame-ancestors 'self'");
    assert_eq!(ancestors("/_sf/guest"), "frame-ancestors 'none'");
    let data = root.join("state/apps/notes/data");
    sf_host::set_embeds(&data, &["https://shop.example".to_owned()]).unwrap();
    let shop = "frame-ancestors 'self' https://shop.example";
    assert_eq!(ancestors("/chat"), shop);
    assert_eq!(ancestors("/help"), "frame-ancestors 'self'");
    assert_eq!(ancestors("/_sf/guest"), shop);
    assert_eq!(get("/_sf/guest", "").header("x-frame-options"), None);
    let sign_out = |dest: &str| {
        let dest = format!("Sec-Fetch-Dest: {dest}\r\n");
        let out = request_with(&url, &notes, "POST", "/_sf/guest/sign-out", "", "", &dest);
        out.header("set-cookie").unwrap().to_owned()
    };
    assert!(sign_out("iframe").contains("SameSite=None; Partitioned"));
    assert!(sign_out("document").contains("SameSite=Lax"));
    std::fs::remove_file(&document).unwrap();

    // The link a page gives tells the app what it opens, whatever the client says it does.
    let secret = "s".repeat(43);
    let store =
        rusqlite::Connection::open(find(&root.join("state/apps/notes"), "host.sqlite").unwrap())
            .unwrap();
    let kept = URL_SAFE_NO_PAD.encode(Sha256::digest(secret.as_bytes()));
    store
        .execute(
            "INSERT INTO guest_link (token, id, page, params, expires) VALUES (?1, 'lnk_1', '/q/:id', '{\"id\":\"é\"}', 99999999999)",
            [kept],
        )
        .unwrap();
    let held = |secret: &str| {
        let header = format!("x-stackforge-link: {secret}\r\n");
        let seen = request_with(&url, &notes, "GET", "/actor", &session, "", &header);
        serde_json::from_str::<Value>(&seen.body).unwrap()["link"].clone()
    };
    assert_eq!(
        held(&secret),
        serde_json::json!({ "id": "lnk_1", "page": "/q/:id", "params": { "id": "é" } })
    );
    assert_eq!(held("other"), Value::Null);

    // It opens nothing of the members, and another site's page cannot use it.
    let members = format!("notes.acme.localhost:{port}");
    assert_eq!(
        request(&url, &members, "GET", "/actor", &session, "").status,
        303
    );
    let forged = request_with(
        &url,
        &notes,
        "POST",
        "/api/site.mine",
        &session,
        "",
        elsewhere,
    );
    assert_eq!(forged.status, 403);

    let out = request(&url, &notes, "POST", "/_sf/guest/sign-out", &session, "");
    assert_eq!(out.status, 303);
    assert_eq!(get("/actor", &session).status, 303);
    server.shutdown();
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn an_app_lives_at_a_domain_of_its_own() {
    let root = std::env::temp_dir().join(format!("sf-own-domain-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let bundle = root.join("bundle");
    copy_dir(&crate_dir.join("tests/app"), &bundle);
    let _pinned = std::fs::copy(
        crate_dir.join("../../.prototools"),
        root.join(".prototools"),
    )
    .is_ok();
    let config = ServeConfig {
        server: None,
        apps: vec![AppConfig {
            name: "notes".to_owned(),
            bundle_dir: bundle,
            secrets: BTreeMap::new(),
            always_on: false,
        }],
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.localhost".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        install: None,
        sign_in: Some(SignInConfig {
            scheme: "http".into(),
            domains: BTreeMap::from([(
                "notes".to_owned(),
                vec![
                    "support.acme.example".to_owned(),
                    "help.acme.example".to_owned(),
                ],
            )]),
            ..SignInConfig::default()
        }),
    };
    let server = serve(config, |_| {}).expect("the server starts (is Bun on the PATH?)");
    let url = server.url().to_owned();
    let port = url.rsplit(':').next().unwrap();
    let own = format!("support.acme.example:{port}");
    let org = server.org().unwrap();
    org.invite("ada@acme.test", &["admin"], None).unwrap();
    let link = last_mail(&root.join("state/outbox"), "ada@acme.test");
    let token = link.split("token=").nth(1).unwrap();
    let token = token.split_whitespace().next().unwrap();

    // The other addresses lead to the first one, page for page.
    let page = "Accept: text/html\r\nSec-Fetch-Mode: navigate\r\n";
    for other in ["notes.acme.localhost", "help.acme.example"] {
        let host = format!("{other}:{port}");
        let sent = request_with(&url, &host, "GET", "/a?b=1", "", "", page);
        assert_eq!(sent.status, 303, "{other}");
        let there = format!("http://{own}/a?b=1");
        assert_eq!(sent.header("location"), Some(there.as_str()));
    }

    // Signing in stays where the session lives, and comes back to the app's domain.
    let asked = request_with(&url, &own, "GET", "/origin", "", "", page);
    let (sign_in, start) = split(asked.header("location").unwrap());
    assert_eq!(sign_in, format!("sign-in.acme.localhost:{port}"));
    let form = format!("token={token}&email=ada%40acme.test&name=Ada&app=notes&return=/origin");
    let joined = request(&url, &sign_in, "POST", "/invite", "", &form);
    let cookie = joined.cookie("__Host-sf_org").unwrap();
    let cookie = format!("__Host-sf_org={cookie}");
    let handed = request(&url, &sign_in, "GET", &start, &cookie, "");
    let (host, session) = split(handed.header("location").unwrap());
    assert_eq!(host, own);
    let traded = request(&url, &host, "GET", &session, "", "");
    let app = traded.cookie("__Host-sf_session").unwrap();
    let app = format!("__Host-sf_session={app}");
    let said = request(&url, &own, "GET", "/origin", &app, "");
    assert_eq!(said.body, format!("\"http://{own}\""));

    let form_page = request(&url, &sign_in, "GET", "/", "", "");
    let csp = form_page.header("content-security-policy").unwrap();
    assert!(csp.contains(&format!("http://{own}")), "{csp}");
    server.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}
