//! The sign-in of members on a server end to end (P2-13, C10): an invited person gets the mail,
//! joins, and one sign-in opens two apps, each with its own cookie and the person's levels; a
//! member signs in with a code by mail; signing out of one app closes them all. Needs Bun on the
//! PATH (`scripts/setup`), or STACKFORGE_TEST_JS.

#![cfg(test)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use serde_json::Value;
use sf_serve::serve::{AppConfig, ServeConfig, quick_policy, serve};
use sf_serve::sign_in::SignInConfig;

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

#[test]
fn members_sign_in_once_for_every_app_and_sign_out_of_all() {
    let root = std::env::temp_dir().join(format!("sf-sign-in-{}", std::process::id()));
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
    let server = serve(config, |_| {}).expect("the server starts (is Bun on the PATH?)");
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
    let nobody = request(&url, &hub, "GET", "/_sf/notifications", "", "");
    assert_eq!(nobody.status, 401);

    // She turns Notes off, then on again, and pauses: the inbox says until when.
    let settings = "/_sf/notifications/settings";
    let choose = |body: &str, header: &str| {
        request_with(&url, &hub, "POST", settings, &hub_session, body, header).status
    };
    let chosen = || -> Value {
        let reply = request(&url, &hub, "GET", settings, &hub_session, "");
        serde_json::from_str(&reply.body).unwrap()
    };
    assert_eq!(chosen()["apps"][0]["inApp"], true);
    assert_eq!(choose(r#"{"app":"notes","inApp":false}"#, ""), 403);
    assert_eq!(choose(r#"{"app":"notes","inApp":"no"}"#, from_page), 400);
    assert_eq!(choose(r#"{"app":"tasks","inApp":false}"#, from_page), 404);
    assert_eq!(choose(r#"{"app":"notes","inApp":false}"#, from_page), 200);
    assert_eq!(chosen()["apps"][0]["inApp"], false);
    assert_eq!(chosen()["apps"][0]["email"], true);
    assert_eq!(notify(&ada, "Unheard")["result"]["status"], "muted");
    assert_eq!(choose(r#"{"app":"notes","inApp":true}"#, from_page), 200);
    let later = now() + 3600;
    assert_eq!(inbox("")["pausedUntil"], Value::Null);
    let pause = format!("{{\"pausedUntil\":{later}}}");
    assert_eq!(choose(&pause, from_page), 200);
    assert_eq!(inbox("")["pausedUntil"], later);
    assert_eq!(choose(r#"{"pausedUntil":null}"#, from_page), 200);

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
