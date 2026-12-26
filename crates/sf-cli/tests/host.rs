//! `stackforge host` with the real binary: a server made from nothing behind a proxy, two apps of
//! the catalog built and installed on it, a member who joins by an invitation link, a version
//! that asks for more and waits, a kill -9, and a stop.
//!
//! It needs Bun, as the CI has: it never skips.

#![cfg(test)]
#![cfg(unix)]

#[expect(
    dead_code,
    reason = "this test uses the binary and the repository only"
)]
mod common;

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use common::{BIN, repo};
use serde_json::{Value, json};

const DOMAIN: &str = "acme.test";

/// The running server, killed with the test.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _killed = self.0.kill();
        let _reaped = self.0.wait();
    }
}

struct Host {
    dir: PathBuf,
    port: u16,
}

impl Host {
    /// Makes a server in `dir`, listening on free ports.
    fn init(dir: &Path) -> Self {
        let host = Self {
            dir: dir.to_path_buf(),
            port: free_port(),
        };
        let state = dir.join("state");
        let (code, end) = host.run(&[
            "init",
            "--org",
            "acme",
            "--name",
            "Acme",
            "--domain",
            DOMAIN,
            "--admin",
            "ada@acme.test",
            "--https",
            "proxy",
            "--state",
            state.to_str().unwrap(),
        ]);
        assert_eq!(code, 0, "{end}");
        assert!(end["instance"].as_str().unwrap().starts_with("inst_"));
        let file = dir.join("host.toml");
        let text = std::fs::read_to_string(&file)
            .unwrap()
            .replace(":8080", &format!(":{}", host.port))
            .replace(":9464", &format!(":{}", free_port()));
        std::fs::write(file, text).unwrap();
        host
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(BIN);
        command
            .arg("host")
            .args(args)
            .arg("--json")
            .arg("--config")
            .arg(self.dir.join("host.toml"))
            .current_dir(&self.dir);
        command
    }

    /// Runs a command: its exit code and its last event.
    fn run(&self, args: &[&str]) -> (i32, Value) {
        let output = self.command(args).output().unwrap();
        let text = String::from_utf8_lossy(&output.stdout).into_owned();
        let lines: Vec<Value> = text
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect();
        let mut end = lines.last().cloned().unwrap_or(Value::Null);
        if let Some(d) = lines.iter().find(|l| l["event"] == "diagnostic") {
            end["said"] = d.clone();
        }
        (output.status.code().unwrap_or(-1), end)
    }

    fn start(&self) -> Running {
        let mut child = self
            .command(&["start"])
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let deadline = Instant::now() + Duration::from_secs(60);
        for line in lines.by_ref().map_while(Result::ok) {
            assert!(Instant::now() < deadline, "not ready in time");
            if line.contains("\"kind\":\"ready\"") {
                // Read until the end: a full pipe would stop the server.
                std::thread::spawn(move || lines.for_each(drop));
                return Running(child);
            }
            eprintln!("{line}");
        }
        panic!("the server stopped: {:?}", child.wait());
    }

    /// One request, as the proxy in front passes it.
    fn request(&self, label: &str, method: &str, path: &str, cookie: &str, body: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        let kind = if body.starts_with('{') {
            "application/json"
        } else {
            "application/x-www-form-urlencoded"
        };
        write!(
            stream,
            "{method} {path} HTTP/1.0\r\nHost: {label}.{DOMAIN}\r\nX-Forwarded-Proto: https\r\nCookie: {cookie}\r\nContent-Type: {kind}\r\nAccept: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut answer = String::new();
        let _read = stream.read_to_string(&mut answer);
        answer
    }
}

fn free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap().port()
}

fn cookie(answer: &str, name: &str) -> String {
    answer
        .lines()
        .filter_map(|l| {
            let (key, value) = l.split_once(": ")?;
            key.eq_ignore_ascii_case("set-cookie").then_some(value)
        })
        .find_map(|v| v.split(';').next()?.strip_prefix(&format!("{name}=")))
        .unwrap_or_else(|| panic!("no cookie {name} in {answer}"))
        .to_owned()
}

fn location(answer: &str) -> &str {
    answer
        .lines()
        .find_map(|l| {
            l.strip_prefix("location: ")
                .or(l.strip_prefix("Location: "))
        })
        .unwrap_or_else(|| panic!("no location in {answer}"))
}

/// Builds an app of the catalog, not sealed.
fn build(app: &str, out: &Path) -> PathBuf {
    build_in(&repo().join("catalog").join(app), app, out)
}

fn build_in(source: &Path, app: &str, out: &Path) -> PathBuf {
    let file = out.join(format!("{app}.sfb"));
    let output = Command::new(BIN)
        .arg("build")
        .arg("-C")
        .arg(source)
        .arg("--out")
        .arg(&file)
        .env("STACKFORGE_PACKAGES", repo().join("packages"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    file
}

fn signal(server: &Running, name: &str) {
    let sent = Command::new("kill")
        .args([name, &server.0.id().to_string()])
        .status()
        .unwrap();
    assert!(sent.success());
}

/// A member joins by the link the operator gets, and opens Notes: the session's cookie.
fn join(host: &Host, app: &str, email: &str) -> String {
    let (code, end) = host.run(&["invite", email, "--team", "admin"]);
    assert_eq!(code, 0, "{end}");
    let link = end["link"].as_str().unwrap();
    let token = link
        .strip_prefix(&format!("https://sign-in.{DOMAIN}/invite?token="))
        .unwrap_or_else(|| panic!("{link}"));
    let joined = host.request(
        "sign-in",
        "POST",
        "/invite",
        "",
        &format!(
            "token={token}&email={}&name=Member",
            email.replace('@', "%40")
        ),
    );
    let org = cookie(&joined, "__Host-sf_org");
    let handshake = host.request(
        "sign-in",
        "GET",
        &format!("/?app={app}&return=%2F"),
        &format!("__Host-sf_org={org}"),
        "",
    );
    let to = location(&handshake)
        .strip_prefix(&format!("https://{app}.{DOMAIN}"))
        .unwrap()
        .to_owned();
    format!(
        "__Host-sf_session={}",
        cookie(&host.request(app, "GET", &to, "", ""), "__Host-sf_session")
    )
}

/// The processes that run a file of `state`, by their command line.
fn processes(state: &Path) -> Vec<String> {
    let listed = Command::new("ps").args(["-eo", "args"]).output().unwrap();
    let launcher = state.join("launcher/launcher.mjs");
    String::from_utf8_lossy(&listed.stdout)
        .lines()
        .filter(|l| l.contains(launcher.to_str().unwrap()))
        .map(str::to_owned)
        .collect()
}

/// An app that keeps a field closed (`sealed`).
fn pay(dir: &Path) -> PathBuf {
    let source = dir.join("pay");
    let files = [
        (
            "package.json",
            r#"{ "name": "pay", "version": "1.0.0", "private": true, "type": "module" }"#,
        ),
        (
            "app.ts",
            r#"import { app } from "@stackforge/sdk";
export default app({
  id: "acme.pay",
  name: "Pay",
  modules: ["pay"],
  interfaces: ["api"],
  access: { profiles: { clerk: { label: "Clerk", levels: ["read", "write"], default: true } } },
  data: [{ domain: "acme.payroll", mode: "write", fields: ["staff.iban"], why: "Pays the salaries." }],
});
"#,
        ),
        (
            "modules/pay/data/tables/staff.table.ts",
            r#"import { sealed, table, z } from "@stackforge/sdk";
export const staff = table("staff", {
  description: "Who is paid.",
  row: z.object({ id: z.string(), iban: sealed(z.string(), { show: "last4" }).nullable() }),
});
"#,
        ),
        (
            "modules/pay/actions/add.action.ts",
            r#"import { action, z } from "@stackforge/sdk";
import { staff } from "../data/tables/staff.table.ts";
export const add = action(
  { name: "pay.add", description: "Adds someone.", access: "write", input: z.object({ id: z.string(), iban: z.string() }), output: z.string() },
  async ({ id, iban }, { staff: rows, enclave }) => (await rows.insert({ id, ...(await enclave.seal(staff, { iban })) })).iban!.masked,
);
"#,
        ),
        (
            "modules/pay/actions/open.action.ts",
            r#"import { action, z } from "@stackforge/sdk";
import { staff } from "../data/tables/staff.table.ts";
export const open = action(
  { name: "pay.open", description: "Opens an address.", access: "write", input: z.object({ id: z.string() }), output: z.object({ iban: z.string().nullable() }) },
  ({ id }, { enclave }) => enclave.open(staff, id, ["iban"], { why: "Pays June" }),
);
"#,
        ),
        ("modules/pay/actions/add.action.test.ts", "export {};"),
        ("modules/pay/actions/open.action.test.ts", "export {};"),
        (
            "migrations/20261225000000_staff.sql",
            "CREATE TABLE \"staff\" (\"id\" TEXT PRIMARY KEY NOT NULL, \"iban\" TEXT,\n  \"createdAt\" TEXT NOT NULL, \"updatedAt\" TEXT NOT NULL, \"createdBy\" TEXT) STRICT;\n",
        ),
    ];
    for (path, text) in files {
        let path = source.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    let modules = repo().join("catalog/notes/node_modules");
    std::os::unix::fs::symlink(modules, source.join("node_modules")).unwrap();
    build_in(&source, "pay", dir)
}

/// A closed field opens under an agreement, for a person, and never after it ends.
#[test]
fn an_admin_agrees_to_the_fields_an_app_opens() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::init(dir.path());
    let bundle = pay(dir.path());
    let _server = host.start();
    let (code, end) = host.run(&["install", bundle.to_str().unwrap()]);
    assert_eq!((code, &end["outcome"]), (0, &json!("live")), "{end}");
    let session = join(&host, "pay", "jules@acme.test");
    let call = |name: &str, body: &str| {
        let path = format!("/api/pay.{name}");
        host.request("pay", "POST", &path, &session, body)
    };
    let add = r#"{"id":"ada","iban":"FR7630006000011234564521"}"#;

    let (code, end) = host.run(&["agreements"]);
    let asked = &end["agreements"][0];
    assert_eq!((code, &asked["domain"]), (0, &json!("acme.payroll")));
    assert_eq!(asked["agreement"], Value::Null, "{end}");
    let refused = call("add", add);
    assert!(refused.starts_with("HTTP/1.0 403"), "{refused}");

    let domain = ["pay", "--domain", "acme.payroll"];
    let agree = [&["agree"], &domain[..], &["--days", "30", "--per-day", "1"]].concat();
    let (code, end) = host.run(&agree);
    let given = &end["agreements"][0]["agreement"];
    assert_eq!((code, &given["per_day"]), (0, &json!(1)), "{end}");
    assert_ne!(host.run(&["agree", "pay", "--domain", "acme.other"]).0, 0);

    let added = call("add", add);
    assert!(added.contains("•••• 4521"), "{added}");
    let opened = call("open", r#"{"id":"ada"}"#);
    assert!(opened.contains("FR7630006000011234564521"), "{opened}");
    let again = call("open", r#"{"id":"ada"}"#);
    assert!(again.starts_with("HTTP/1.0 429"), "{again}");

    let (code, end) = host.run(&[&["end-agreement"], &domain[..]].concat());
    assert_eq!(code, 0, "{end}");
    assert_eq!(end["agreements"][0]["agreement"], Value::Null, "{end}");
    let closed = call("open", r#"{"id":"ada"}"#);
    assert!(closed.starts_with("HTTP/1.0 403"), "{closed}");
}

#[test]
fn an_organization_runs_its_own_server() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::init(dir.path());
    // A server is made once.
    assert_eq!(
        host.run(&[
            "init", "--org", "acme", "--name", "Acme", "--domain", DOMAIN, "--admin", "a@b.c"
        ])
        .0,
        1
    );
    let mut server = host.start();
    let (notes, admin) = (build("notes", dir.path()), build("admin", dir.path()));

    // Unsealed bundles, sealed here with the Organization's key; Administration is a system app,
    // which needs a Clearance too.
    for (bundle, label) in [(&notes, "notes"), (&admin, "admin")] {
        let (code, end) = host.run(&["install", bundle.to_str().unwrap()]);
        assert_eq!(
            (code, &end["outcome"]),
            (0, &json!("live")),
            "{label}: {end}"
        );
    }
    let (code, end) = host.run(&["install", notes.to_str().unwrap()]);
    assert_eq!(
        (code, &end["outcome"]),
        (0, &json!("already-live")),
        "{end}"
    );
    let (code, status) = host.run(&["status"]);
    assert_eq!(code, 0, "{status}");
    assert_eq!(status["apps"].as_array().unwrap().len(), 2, "{status}");

    let session = join(&host, "notes", "jules@acme.test");
    let written = host.request(
        "notes",
        "POST",
        "/api/notes.create",
        &session,
        r#"{"title":"Kept","body":"over a crash"}"#,
    );
    assert!(written.starts_with("HTTP/1.0 200"), "{written}");

    // The server dies at once: its apps' processes end with it, and the next start finds the
    // data, the apps and the session.
    let state = dir.path().join("state");
    assert!(!processes(&state).is_empty());
    signal(&server, "-KILL");
    let _dead = server.0.wait();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !processes(&state).is_empty() {
        assert!(Instant::now() < deadline, "left: {:?}", processes(&state));
        std::thread::sleep(Duration::from_millis(50));
    }
    let mut server = host.start();
    let listed = host.request("notes", "POST", "/api/notes.list", &session, "{}");
    assert!(listed.contains("Kept"), "{listed}");

    // Backed up while it runs; what comes after is lost by the restore, and kept aside.
    let (code, end) = host.run(&["backup"]);
    assert_eq!(code, 0, "{end}");
    let backup = end["backup"]["path"].as_str().unwrap().to_owned();
    assert_eq!(end["backup"]["damaged"], json!([]));
    let later = host.request(
        "notes",
        "POST",
        "/api/notes.create",
        &session,
        r#"{"title":"Later","body":"after the backup"}"#,
    );
    assert!(later.starts_with("HTTP/1.0 200"), "{later}");
    let (code, end) = host.run(&["restore", &backup]);
    assert_eq!(code, 1, "never under a running server: {end}");
    signal(&server, "-TERM");
    let _stopped = server.0.wait();
    let (code, end) = host.run(&["restore", &backup]);
    assert_eq!(code, 0, "{end}");
    let aside = PathBuf::from(end["aside"].as_str().unwrap());
    assert!(aside.join("members.sqlite").is_file());
    let mut server = host.start();
    let refused = host.request("notes", "POST", "/api/notes.list", &session, "{}");
    assert!(!refused.starts_with("HTTP/1.0 200"), "{refused}");
    let session = join(&host, "notes", "nina@acme.test");
    let listed = host.request("notes", "POST", "/api/notes.list", &session, "{}");
    assert!(
        listed.contains("Kept") && !listed.contains("Later"),
        "{listed}"
    );

    // The machine is lost: another one starts from the backup and the recovery key.
    signal(&server, "-KILL");
    let _dead = server.0.wait();
    let kept = tempfile::tempdir().unwrap();
    let (moved, key) = (kept.path().join("a.sfbackup"), kept.path().join("key"));
    std::fs::copy(&backup, &moved).unwrap();
    std::fs::copy(dir.path().join("recovery.key"), &key).unwrap();
    for gone in ["host.toml", "recovery.key"] {
        std::fs::remove_file(dir.path().join(gone)).unwrap();
    }
    std::fs::remove_dir_all(dir.path().join("state")).unwrap();
    let moved = moved.to_str().unwrap();
    let (code, end) = host.run(&["restore", moved]);
    assert_eq!(code, 1, "it needs the recovery key: {end}");
    let key = key.to_str().unwrap();
    let (code, end) = host.run(&["restore", moved, "--key-file", key]);
    assert_eq!(code, 0, "{end}");
    let mut server = host.start();
    let session = join(&host, "notes", "nina@acme.test");
    let listed = host.request("notes", "POST", "/api/notes.list", &session, "{}");
    assert!(listed.contains("Kept"), "{listed}");

    // Paused: its people read why, and everything is there when it runs again.
    let (code, end) = host.run(&["pause", "notes", "--message", "Back on Monday."]);
    assert_eq!(code, 0, "{end}");
    assert_eq!(end["pause"]["paused"]["by"], "organization", "{end}");
    let paused = host.request("notes", "POST", "/api/notes.list", &session, "{}");
    assert!(paused.starts_with("HTTP/1.0 503"), "{paused}");
    assert!(paused.contains("Back on Monday."), "{paused}");
    let (_, status) = host.run(&["status"]);
    let shown = status["apps"].as_array().unwrap();
    let notes_shown = shown.iter().find(|a| a["app"] == "notes").unwrap();
    assert!(notes_shown["pause"]["paused"].is_object(), "{notes_shown}");
    let (code, end) = host.run(&["held-mails", "notes"]);
    assert_eq!((code, &end["pause"]["heldMails"]), (0, &json!(0)), "{end}");
    let (code, end) = host.run(&["resume", "notes"]);
    assert_eq!(code, 0, "{end}");
    let listed = host.request("notes", "POST", "/api/notes.list", &session, "{}");
    assert!(listed.contains("Kept"), "{listed}");

    let (code, end) = host.run(&["remove", "notes"]);
    assert_eq!(code, 0, "{end}");
    let gone = host.request("notes", "GET", "/", &session, "");
    assert!(gone.starts_with("HTTP/1.0 404"), "{gone}");
    // It waits, and comes back with its data and its access.
    let (code, end) = host.run(&["removed"]);
    assert_eq!((code, &end["apps"][0]["app"]), (0, &json!("notes")));
    let (code, end) = host.run(&["put-back", "notes"]);
    assert_eq!(code, 0, "{end}");
    let listed = host.request("notes", "POST", "/api/notes.list", &session, "{}");
    assert!(listed.contains("Kept"), "{listed}");

    // Erased, once confirmed: the backup that holds it does not bring it back.
    let (code, end) = host.run(&["backup"]);
    assert_eq!(code, 0, "{end}");
    let backup = end["backup"]["path"].as_str().unwrap().to_owned();

    // `notes` says of no table how long it keeps its rows: there is nothing to set.
    let (code, end) = host.run(&["retention", "notes"]);
    assert_eq!((code, &end["tables"]), (0, &json!([])), "{end}");
    let set = ["retention", "notes", "--table", "notes", "--days", "9"];
    assert_ne!(host.run(&set).0, 0);

    // The audit log is kept without end, unless an admin says how long.
    for (args, days) in [
        (vec!["audit-retention"], json!(null)),
        (vec!["audit-retention", "--days", "365"], json!(365)),
        (vec!["audit-retention"], json!(365)),
        (vec!["audit-retention", "--forever"], json!(null)),
    ] {
        let (code, end) = host.run(&args);
        assert_eq!((code, &end["days"]), (0, &days), "{end}");
    }

    // Nothing erases who is held, nor an app that may hold data of them, until the hold ends.
    let hold = ["hold", "jules@acme.test", "--why", "a dispute"];
    let (code, end) = host.run(&hold);
    assert_eq!(
        (code, &end["people"][0]["why"]),
        (0, &json!("a dispute")),
        "{end}"
    );
    let refused = [
        "erase-person",
        "jules@acme.test",
        "--confirm",
        "jules@acme.test",
    ];
    assert_ne!(host.run(&refused).0, 0);
    let row = [
        "hold",
        "--app",
        "notes",
        "--row",
        "notes/none",
        "--why",
        "x",
    ];
    assert_ne!(host.run(&row).0, 0);
    let (code, end) = host.run(&["end-hold", "jules@acme.test"]);
    assert_eq!((code, &end["people"]), (0, &json!([])), "{end}");

    // The copy of what is held of a person, then their erasure, once confirmed.
    let who = "jules@acme.test";
    let copy = dir.path().join("jules.json");
    let (code, end) = host.run(&["export-person", who, "--out", copy.to_str().unwrap()]);
    assert_eq!(code, 0, "{end}");
    let copy: Value = serde_json::from_slice(&std::fs::read(&copy).unwrap()).unwrap();
    assert_eq!(copy["person"]["email"], who, "{copy}");
    assert_eq!(copy["unable"], json!([]), "{copy}");
    let mentions = copy["apps"]["notes"]["mentions"].as_object().unwrap();
    assert!(!mentions.is_empty(), "{copy}");
    assert_ne!(host.run(&["erase-person", who]).0, 0);
    let (code, end) = host.run(&["erase-person", who, "--confirm", who]);
    assert_eq!(
        (code, &end["erasure"]["erased"]),
        (0, &json!(true)),
        "{end}"
    );
    assert_ne!(host.run(&["export-person", who, "--out", "-"]).0, 0);
    let listed = host.request("notes", "POST", "/api/notes.list", &session, "{}");
    assert!(listed.contains("Kept"), "{listed}");

    let erase = ["remove", "notes", "--keep-days", "0"];
    assert_ne!(host.run(&erase).0, 0);
    let (code, end) = host.run(&[&erase[..], &["--confirm", "notes"]].concat());
    assert_eq!((code, &end["outcome"]), (0, &json!("erased")), "{end}");
    signal(&server, "-TERM");
    let stopped = server.0.wait().unwrap();
    assert!(stopped.success(), "SIGTERM stops it cleanly: {stopped}");
    let (code, end) = host.run(&["restore", &backup]);
    assert_eq!((code, &end["leftOut"]), (0, &json!(["notes"])), "{end}");
    assert!(!dir.path().join("state/apps/notes").exists());
    let members = std::fs::read(dir.path().join("state/members.sqlite")).unwrap();
    let holds = |text: &str| members.windows(text.len()).any(|w| w == text.as_bytes());
    assert!(holds("nina@acme.test") && !holds(who));
    let (code, end) = host.run(&["status"]);
    assert_eq!(code, 1, "{end}");
}
