//! Administration end to end with the real catalog apps (P2-14): Administration and Notes are
//! built with the real binary and served by one server with members. Camille, of the admin
//! team, signs in and opens Administration in a browser session: she invites a member, makes a
//! team, puts Jules in it and gives the team a role of Notes; Jules then gets that role and no
//! more. The audit of every app reads back filtered by member, by app and by decision.
//!
//! Approving a waiting version needs an installed app (sealed bundles, a Clearance for the
//! system permissions): sf-serve tests it (`src/admin.rs`, `tests/install.rs`).
//! It needs Bun, as the CI has: it never skips.

#![cfg(test)]
#![cfg(unix)]

#[expect(
    dead_code,
    reason = "this test uses the binary and the repository only"
)]
mod common;

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

use common::{end, repo, stackforge};
use serde_json::{Value, json};
use sf_core::access::Method;
use sf_serve::serve::{AppConfig, ServeConfig, quick_policy, serve};
use sf_serve::sign_in::SignInConfig;

/// Builds a catalog app with the real binary and unpacks its bundle into `into`.
fn build(app: &str, into: &Path) {
    let (code, events) = stackforge(&repo().join("catalog").join(app), &["build"]);
    assert_eq!(code, 0, "build {app}: {events:#?}");
    let sfb = end(&events)["bundle"].as_str().unwrap().to_owned();
    for (path, bytes) in sf_bundle::read_sfb(Path::new(&sfb)).unwrap() {
        let target = into.join(&path);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(target, bytes).unwrap();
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

/// One HTTP/1.0 request (the answer is never chunked) with a cookie and a JSON body.
fn request(url: &str, host: &str, method: &str, path: &str, cookie: &str, body: &str) -> Reply {
    let mut stream = TcpStream::connect(url.trim_start_matches("http://")).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(60)))
        .unwrap();
    write!(
        stream,
        "{method} {path} HTTP/1.0\r\nHost: {host}\r\nCookie: {cookie}\r\nContent-Type: application/json\r\nAccept: application/json\r\nContent-Length: {}\r\n\r\n{body}",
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

/// The query string of a query: its input as JSON, percent-encoded.
fn input(value: &Value) -> String {
    let mut out = String::from("?input=");
    for byte in value.to_string().bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// A browser session of `person` in `app`: an Organization session, the handshake, then the
/// app's own cookie.
struct Session {
    url: String,
    host: String,
    cookie: String,
}

impl Session {
    fn open(url: &str, port: &str, org_token: &str, app: &str) -> Self {
        let sign_in = format!("sign-in.acme.localhost:{port}");
        let start = request(
            url,
            &sign_in,
            "GET",
            &format!("/?app={app}&return=/"),
            &format!("__Host-sf_org={org_token}"),
            "",
        );
        assert_eq!(start.status, 303, "{}", start.body);
        let location = start
            .header("location")
            .unwrap()
            .trim_start_matches("http://");
        let (host, handshake) = location.split_once('/').unwrap();
        let back = request(url, host, "GET", &format!("/{handshake}"), "", "");
        assert_eq!(back.status, 303, "{}", back.body);
        Self {
            url: url.to_owned(),
            host: host.to_owned(),
            cookie: format!(
                "__Host-sf_session={}",
                back.cookie("__Host-sf_session").unwrap()
            ),
        }
    }

    /// An action or a query: the whole answer, `{ ok, result | error }`.
    fn call(&self, method: &str, op: &str, args: &Value) -> Value {
        let (path, body) = if method == "GET" {
            (format!("/api/{op}{}", input(args)), String::new())
        } else {
            (format!("/api/{op}"), args.to_string())
        };
        let reply = request(&self.url, &self.host, method, &path, &self.cookie, &body);
        serde_json::from_str(&reply.body)
            .unwrap_or_else(|_| panic!("{op}: {} {}", reply.status, reply.body))
    }

    fn post(&self, op: &str, args: Value) -> Value {
        let answer = self.call("POST", op, &args);
        assert_eq!(answer["ok"], true, "{op}: {answer}");
        answer["result"].clone()
    }

    fn get(&self, op: &str, args: Value) -> Value {
        let answer = self.call("GET", op, &args);
        assert_eq!(answer["ok"], true, "{op}: {answer}");
        answer["result"].clone()
    }
}

#[test]
fn an_admin_runs_members_teams_roles_and_the_audit_in_administration() {
    let work = tempfile::tempdir().unwrap();
    let root = work.path();
    for app in ["admin", "notes"] {
        build(app, &root.join("bundles").join(app));
    }
    let _pinned = std::fs::copy(repo().join(".prototools"), root.join(".prototools")).is_ok();
    let apps = ["admin", "notes"]
        .iter()
        .map(|name| AppConfig {
            name: (*name).to_owned(),
            bundle_dir: root.join("bundles").join(name),
            secrets: BTreeMap::new(),
            always_on: false,
        })
        .collect();
    let server = serve(
        ServeConfig {
            server: None,
            apps,
            state_dir: root.join("state"),
            listen: "127.0.0.1:0".parse().unwrap(),
            base_domain: Some("acme.localhost".into()),
            js_runtime: PathBuf::from("bun"),
            policy: quick_policy(None),
            trust: None,
            install: None,
            sign_in: Some(SignInConfig {
                scheme: "http".into(),
                org_name: "Acme".into(),
                ..SignInConfig::default()
            }),
        },
        |_| {},
    )
    .expect("the server starts (is Bun on the PATH?)");
    let url = server.url().to_owned();
    let port = url.rsplit(':').next().unwrap().to_owned();
    let org = server.org().unwrap();

    // Camille is an admin; Jules is a member of no team yet.
    let (camille, jules, camille_token, jules_token) = {
        let members = org.members();
        let camille = members
            .add_person("camille@acme.test", Some("Camille"), false, 0)
            .unwrap();
        members.add_to_team("admin", &camille).unwrap();
        let jules = members
            .add_person("jules@acme.test", Some("Jules"), false, 0)
            .unwrap();
        let now = i64::try_from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs(),
        )
        .unwrap();
        let token = |p: &str| members.start_session(p, Method::EmailCode, now).unwrap().1;
        let (ct, jt) = (token(&camille), token(&jules));
        (camille, jules, ct, jt)
    };
    let admin = Session::open(&url, &port, &camille_token, "admin");

    // She invites a member: the invitation is listed, never its link.
    let invited = admin.post(
        "people.invite",
        json!({ "email": "nora@acme.test", "teams": [] }),
    );
    assert_eq!(invited["email"], "nora@acme.test", "{invited}");
    let members = admin.get("people.members", json!({}));
    assert!(members.to_string().contains("nora@acme.test"), "{members}");
    assert!(!members.to_string().contains("token="), "{members}");

    // She makes a team and puts Jules in it.
    let team = admin.post("people.putTeam", json!({ "name": "Field work" }));
    assert_eq!(team["id"], "field-work", "{team}");
    admin.post(
        "people.setTeamMember",
        json!({ "team": "field-work", "person": jules, "member": true }),
    );
    let teams = admin.get("people.teams", json!({}));
    assert!(teams.to_string().contains(&jules), "{teams}");

    // Notes: nobody by default, the team reads only.
    let listed = admin.get("apps.list", json!({}));
    let notes = listed
        .as_array()
        .unwrap_or_else(|| panic!("{listed}"))
        .iter()
        .find(|a| a["id"] == "notes")
        .unwrap_or_else(|| panic!("{listed}"))
        .clone();
    let roles: Vec<&str> = notes["profiles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    assert_eq!(roles, ["manager", "reader", "writer"], "{notes}");
    admin.post(
        "apps.setAccess",
        json!({ "app": "notes", "subject": "everyone", "grant": { "kind": "none" } }),
    );
    admin.post(
        "apps.setAccess",
        json!({ "app": "notes", "subject": "team:field-work", "grant": { "kind": "profile", "profile": "reader" } }),
    );
    let jules_notes = Session::open(&url, &port, &jules_token, "notes");
    let refused = jules_notes.call("POST", "notes.create", &json!({ "title": "Gate 3" }));
    assert_eq!(refused["ok"], false, "{refused}");
    assert!(jules_notes.call("GET", "notes.list", &json!({}))["ok"] == true);

    // The writer role: Jules writes. His levels are read again on his next session.
    admin.post(
        "apps.setAccess",
        json!({ "app": "notes", "subject": "team:field-work", "grant": { "kind": "profile", "profile": "writer" } }),
    );
    let jules_notes = Session::open(&url, &port, &jules_token, "notes");
    let note = jules_notes.post("notes.create", json!({ "title": "Gate 3" }));
    assert_eq!(note["title"], "Gate 3", "{note}");

    // The audit: what Camille did in Administration, by member and by app.
    let page = admin.get("audit.search", json!({ "person": camille, "app": "admin" }));
    let events = page["events"]
        .as_array()
        .unwrap_or_else(|| panic!("{page}"));
    let ops: Vec<&str> = events.iter().map(|e| e["op"].as_str().unwrap()).collect();
    for op in [
        "admin.members.invite",
        "admin.teams.put",
        "admin.apps.set_access",
    ] {
        assert!(ops.contains(&op), "{op}: {ops:?}");
    }
    assert!(
        events
            .iter()
            .all(|e| e["actor"]["id"] == camille.as_str() && e["app_id"] == "forgeron.admin"),
        "{page}"
    );
    // Newest first, and the target of each change is named.
    assert_eq!(events[0]["op"], "admin.apps.set_access");
    assert!(
        events
            .iter()
            .any(|e| e["op"] == "admin.teams.set_member" && e["resource"] == "field-work"),
        "{page}"
    );
    let of_jules = admin.get("audit.search", json!({ "person": jules, "app": "admin" }));
    assert_eq!(of_jules["events"], json!([]), "{of_jules}");
    let denied = admin.get("audit.search", json!({ "decision": "deny" }));
    assert!(
        denied["events"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["decision"] == "deny"),
        "{denied}"
    );
    let limited = admin.get("audit.search", json!({ "app": "admin", "limit": 2 }));
    assert_eq!(limited["events"].as_array().unwrap().len(), 2);
    assert_eq!(limited["more"], true);
}
