//! `stackforge deploy`, `status` and `rollback` against Forgeron Cloud running on this computer
//! (workerd, `packages/provider-cloudflare/test/deploy-cloud.ts`): the real binary logs in by the
//! device flow, creates an Organization, makes an app with `create`, deploys it (Forgeron Cloud
//! builds and seals it, the CLI seals it in turn), deploys a second version sending only what
//! changed, says what is live, and goes back to the version before.
//!
//! The builds are real: the server of the builder's container, in an empty folder, installs the
//! app's dependencies from its lockfile and builds it. Only the container itself is missing.
//!
//! It needs Bun, the workspace's packages (workerd among them) and the npm registry, as the CI
//! has: it never skips.

#![cfg(test)]

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{Value, json};

const BIN: &str = env!("CARGO_BIN_EXE_stackforge");

fn repo() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .canonicalize()
        .unwrap()
}

/// Forgeron Cloud on this computer, and a person at a browser who answers it.
struct Cloud {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    url: String,
}

impl Cloud {
    fn start() -> Self {
        let bun = std::env::var("STACKFORGE_BUN").unwrap_or_else(|_| "bun".to_owned());
        let mut child = Command::new(bun)
            .arg("packages/provider-cloudflare/test/deploy-cloud.ts")
            .args(["lea", "moreau"])
            .current_dir(repo())
            .env("STACKFORGE_BIN", BIN)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("Bun runs the cloud of the tests");
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        let mut cloud = Self {
            child,
            stdin: Some(stdin),
            stdout,
            url: String::new(),
        };
        let ready = cloud.answer();
        cloud.url = ready["url"].as_str().unwrap().to_owned();
        cloud
    }

    fn answer(&mut self) -> Value {
        let mut line = String::new();
        self.stdout.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap_or_else(|_| panic!("the cloud said {line:?}"))
    }

    fn ask(&mut self, command: &str) -> Value {
        let stdin = self.stdin.as_mut().unwrap();
        writeln!(stdin, "{command}").unwrap();
        stdin.flush().unwrap();
        self.answer()
    }
}

impl Drop for Cloud {
    /// Closing stdin stops the cloud, workerd with it; killed only if it does not stop.
    fn drop(&mut self) {
        drop(self.stdin.take());
        for _ in 0..100 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _killed = self.child.kill();
        let _waited = self.child.wait();
    }
}

fn stackforge(cloud: &Cloud, home: &Path, dir: &Path, args: &[&str]) -> (i32, Vec<Value>) {
    let output = Command::new(BIN)
        .args(args)
        .arg("--json")
        .current_dir(dir)
        .env("STACKFORGE_ACCOUNT_URL", &cloud.url)
        .env("STACKFORGE_HOME", home)
        .env_remove("STACKFORGE_ORG")
        .env_remove("STACKFORGE_INSTANCE")
        .output()
        .unwrap();
    let events: Vec<Value> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    let code = output.status.code().unwrap_or(-1);
    if code != 0 {
        eprintln!(
            "stackforge {args:?} exited {code}:\n{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
    (code, events)
}

fn end(events: &[Value]) -> &Value {
    events.iter().rev().find(|e| e["event"] == "end").unwrap()
}

/// `stackforge login`: the code it shows, approved in the "browser".
fn login(cloud: &mut Cloud, home: &Path) {
    let mut child = Command::new(BIN)
        .args(["login", "--name", "ci", "--json"])
        .env("STACKFORGE_ACCOUNT_URL", &cloud.url)
        .env("STACKFORGE_HOME", home)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    let code = loop {
        line.clear();
        assert!(out.read_line(&mut line).unwrap() > 0, "login ended early");
        let event: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
        if event["event"] == "device-code" {
            break event["userCode"].as_str().unwrap().to_owned();
        }
    };
    assert_eq!(
        cloud.ask(&format!("approve {code}")),
        json!({ "approved": true })
    );
    assert!(child.wait().unwrap().success(), "login succeeds");
}

/// Sets the version in the project's package.json.
fn set_version(dir: &Path, from: &str, to: &str) {
    let path = dir.join("package.json");
    let text = std::fs::read_to_string(&path).unwrap();
    let (old, new) = (
        format!("\"version\": \"{from}\""),
        format!("\"version\": \"{to}\""),
    );
    assert!(text.contains(&old), "{text}");
    std::fs::write(&path, text.replace(&old, &new)).unwrap();
}

fn phases(events: &[Value]) -> Vec<String> {
    events
        .iter()
        .filter(|e| e["event"] == "phase")
        .map(|e| {
            format!(
                "{}:{}",
                e["name"].as_str().unwrap(),
                e["status"].as_str().unwrap()
            )
        })
        .collect()
}

/// `org backup` with 0.1.0 live, a change (0.2.0 again), then `org restore`.
fn restores_a_backup(cloud: &Cloud, home: &Path, dir: &Path) {
    let live = || {
        let (_, events) = stackforge(cloud, home, dir, &["status"]);
        end(&events)["status"]["live"]["version"].clone()
    };
    let (code, events) = stackforge(cloud, home, dir, &["org", "backup", "moreau"]);
    assert_eq!(code, 0);
    let key = end(&events)["backup"].as_str().unwrap().to_owned();
    let (code, _) = stackforge(cloud, home, dir, &["rollback", "0.2.0"]);
    assert_eq!(code, 0);
    assert_eq!(live(), "0.2.0");

    // Without the handle said twice, nothing leaves this computer.
    let (code, events) = stackforge(cloud, home, dir, &["org", "restore", "moreau", &key]);
    assert_eq!(code, 1, "{events:?}");
    assert_eq!(live(), "0.2.0");

    let restore = ["org", "restore", "moreau", &key, "--confirm", "moreau"];
    let (code, events) = stackforge(cloud, home, dir, &restore);
    assert_eq!(code, 0);
    assert_eq!(end(&events)["apps"], 1);
    assert_eq!(live(), "0.1.0");
    let before = end(&events)["before"].clone();
    let (_, events) = stackforge(cloud, home, dir, &["org", "backups", "moreau"]);
    let backups = &end(&events)["backups"];
    assert_eq!(backups[0]["key"], before);
    assert_eq!(backups[1]["key"], key.as_str());
}

/// The mails of the app: through the Organization's own server, then the platform's again.
fn sends_its_mails(cloud: &Cloud, home: &Path, dir: &Path) {
    let app = "lea.greeter";
    let set = |smtp: &str| {
        let mut child = Command::new(BIN)
            .args(["mail", "sender", "set", "help@moreau.test", "--app", app])
            .args(["--smtp", smtp, "--json"])
            .current_dir(dir)
            .env("STACKFORGE_ACCOUNT_URL", &cloud.url)
            .env("STACKFORGE_HOME", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        // It may refuse the server before it reads the password.
        let _closed = child.stdin.take().unwrap().write_all(b"a password\n");
        let output = child.wait_with_output().unwrap();
        (
            output.status.code().unwrap_or(-1),
            String::from_utf8(output.stdout).unwrap(),
        )
    };
    assert_ne!(set("smtp.moreau.test:25").0, 0);
    let (code, said) = set("smtp.moreau.test:587");
    assert_eq!(code, 0, "{said}");
    assert!(!said.contains("a password"));

    let sender = || {
        let args = ["mail", "sender", "show", "--app", app];
        let (code, events) = stackforge(cloud, home, dir, &args);
        assert_eq!(code, 0);
        end(&events)["sender"].clone()
    };
    assert_eq!(
        sender(),
        json!({ "email": "help@moreau.test", "host": "smtp.moreau.test", "port": 587,
            "user": "help@moreau.test" })
    );
    // Nobody answers at that name.
    let test = ["mail", "test", app, "--to", "lea@client.test"];
    let (code, events) = stackforge(cloud, home, dir, &test);
    assert_ne!(code, 0);
    assert!(events.iter().any(|e| e["code"] == "SF0021"), "{events:?}");

    let remove = ["mail", "sender", "remove", "--app", app];
    assert_eq!(stackforge(cloud, home, dir, &remove).0, 0);
    assert_eq!(sender(), Value::Null);
    let (code, events) = stackforge(cloud, home, dir, &["mail", "list", app, "--cloud"]);
    assert_eq!((code, &end(&events)["mails"]), (0, &json!(0)));
    let (code, events) = stackforge(cloud, home, dir, &["mail", "blocked", "list", "--cloud"]);
    assert_eq!((code, &end(&events)["addresses"]), (0, &json!(0)));
    let unblock = ["mail", "blocked", "remove", "a@b.test", "--cloud"];
    let (code, events) = stackforge(cloud, home, dir, &unblock);
    assert_eq!((code, &end(&events)["unblocked"]), (0, &json!(false)));

    // The owner imposes when the mails that go with the notifications leave.
    let notices = |args: &[&str]| {
        let (code, events) = stackforge(
            cloud,
            home,
            dir,
            &[&["mail", "notices"], args, &["--cloud"]].concat(),
        );
        (code, end(&events)["choices"].clone())
    };
    let app = ["--app", "lea.greeter", "--message", "greeting.late"];
    assert_eq!(notices(&[&["now"][..], &app].concat()), (0, json!(1)));
    assert_ne!(notices(&["now", "--app", "nowhere"]).0, 0);
    assert_eq!(notices(&[&["default"][..], &app].concat()), (0, json!(0)));
    assert_eq!(notices(&[]), (0, json!(0)));
}

/// The account of the text messages: connected, limited, never asked to send here.
fn has_an_account_for_text_messages(cloud: &Cloud, home: &Path, dir: &Path) {
    let run =
        |args: &[&str]| stackforge(cloud, home, dir, &[&["sms"], args, &["--cloud"]].concat());
    let (code, events) = run(&["test", "+33612345678"]);
    assert_ne!(code, 0);
    assert!(events.iter().any(|e| e["code"] == "SF0023"), "{events:?}");
    let mut child = Command::new(BIN)
        .args(["sms", "connect", "ovh", "--account", "sms-ab12345-1"])
        .args(["--key", "app", "--consumer", "c", "--sender", "Moreau"])
        .args(["--country", "+33", "--cloud", "--json"])
        .current_dir(dir)
        .env("STACKFORGE_ACCOUNT_URL", &cloud.url)
        .env("STACKFORGE_HOME", home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"not-a-secret").unwrap();
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "{output:?}");
    assert_eq!(run(&["limit", "50", "--app", "lea.greeter"]).0, 0);
    let (code, events) = run(&["list"]);
    let listed = end(&events);
    assert_eq!((code, &listed["connected"]), (0, &json!(true)));
    assert_eq!(
        (&listed["limit"], &listed["apps"]),
        (&json!(500), &json!(1))
    );
    assert_eq!(run(&["disconnect"]).0, 0);
    assert_eq!(end(&run(&["list"]).1)["connected"], json!(false));
}

/// A chat channel of the app: connected, listed, never posted in here.
fn has_a_chat_channel(cloud: &Cloud, home: &Path, dir: &Path) {
    let app = ["--app", "lea.greeter", "--cloud"];
    let run = |args: &[&str]| stackforge(cloud, home, dir, &[&["chat"], args, &app].concat());
    let connect = |address: &str| {
        let mut child = Command::new(BIN)
            .args(["chat", "connect", "sales", "--json"])
            .args(app)
            .current_dir(dir)
            .env("STACKFORGE_ACCOUNT_URL", &cloud.url)
            .env("STACKFORGE_HOME", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(address.as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        (
            output.status.success(),
            String::from_utf8(output.stdout).unwrap(),
        )
    };
    let (code, events) = run(&["test", "sales"]);
    assert_ne!(code, 0);
    assert!(events.iter().any(|e| e["code"] == "SF0022"), "{events:?}");
    assert!(!connect("https://example.com/services/T0/B0/x").0);
    let (connected, said) = connect("https://hooks.slack.com/services/T0/B0/x\n");
    assert!(connected, "{said}");
    assert!(!said.contains("/services/"));
    let (code, events) = run(&["list"]);
    assert_eq!((code, &end(&events)["channels"]), (0, &json!(1)));
    let slack = |e: &Value| e["name"] == "sales" && e["tool"] == "slack";
    assert!(events.iter().any(slack), "{events:?}");
    assert_eq!(run(&["disconnect", "sales"]).0, 0);
    assert_eq!(end(&run(&["list"]).1)["channels"], 0);
}

/// A domain of its own for the app: the line to add to the DNS, and what still lacks.
fn has_a_domain_of_its_own(cloud: &Cloud, home: &Path, dir: &Path, app: &str) {
    let run = |args: &[&str]| {
        let args = [&["domain"], args].concat();
        let (code, events) = stackforge(cloud, home, dir, &args);
        assert_eq!(code, 0, "{events:?}");
        end(&events).clone()
    };
    let host = "support.moreau.test";
    let added = &run(&["add", host, "--app", app])["domain"];
    assert_eq!(
        (&added["state"], &added["main"]),
        (&json!("waiting"), &json!(true))
    );
    let line = &added["dns"][0];
    assert_eq!(
        (&line["type"], &line["name"]),
        (&json!("CNAME"), &json!(host))
    );
    assert_eq!(run(&["list"])["domains"], 1);
    assert_eq!(run(&["check", host])["domain"]["state"], "waiting");
    assert_eq!(run(&["primary", host])["domain"]["main"], true);
    run(&["remove", host]);
    assert_eq!(run(&["list"])["domains"], 0);
}

/// A second instance: with two, a command asks which one; 0.2.0 goes from one to the other as it
/// is sealed, and deleting the instance leaves the main one alone. 0.1.0 is live again after.
fn uses_another_instance(cloud: &Cloud, home: &Path, dir: &Path) {
    let run = |args: &[&str]| {
        let (code, events) = stackforge(cloud, home, dir, args);
        (code, end(&events).clone())
    };
    let admin = ["--name", "Agence de Lyon", "--admin", "lyon@moreau.test"];
    let (code, made) = run(&[&["instance", "create", "lyon"][..], &admin].concat());
    assert_eq!(code, 0, "{made}");
    assert_eq!(made["instance"]["address"], "moreau--lyon");
    let (_, listed) = run(&["instance", "list"]);
    assert_eq!(listed["instances"][0]["name"], "main");
    assert_eq!(listed["instances"][1]["name"], "lyon");

    let (code, asked) = run(&["status"]);
    assert_eq!((code, &asked["code"]), (1, &json!("SF0019")));
    let (_, main) = run(&["status", "--instance", "main"]);
    assert_eq!(main["status"]["live"]["version"], "0.1.0");
    assert_eq!(run(&["instance", "use", "paris"]).0, 1);
    assert_eq!(run(&["instance", "use", "lyon"]).0, 0);
    let (_, lyon) = run(&["status"]);
    assert_eq!(lyon["status"]["live"], Value::Null);

    // The project is at 0.2.0: built once more for Lyon, then promoted without a build.
    let (code, deployed) = run(&["deploy"]);
    assert_eq!(code, 0, "{deployed}");
    let greeter = "https://greeter-moreau--lyon.forgeron.test/";
    assert_eq!(deployed["address"], greeter);
    let (code, promoted) = run(&["promote", "lea.greeter", "--from", "lyon", "--to", "main"]);
    assert_eq!(code, 0, "{promoted}");
    assert_eq!(promoted["deploy"]["bundle"], deployed["deploy"]["bundle"]);
    let (_, main) = run(&["status", "--instance", "main"]);
    assert_eq!(main["status"]["live"]["version"], "0.2.0");

    assert_eq!(run(&["instance", "delete", "lyon"]).0, 1);
    let (code, _) = run(&["instance", "delete", "lyon", "--confirm", "lyon"]);
    assert_eq!(code, 0);
    assert_eq!(run(&["instance", "use", "main"]).0, 0);
    assert_eq!(run(&["rollback", "0.1.0"]).0, 0);
}

/// The log of the app in the cloud, by the same commands as on this computer.
fn reads_the_log(cloud: &Cloud, home: &Path, dir: &Path) {
    let (code, events) = stackforge(cloud, home, dir, &["logs", "--cloud", "--since", "1h"]);
    assert_eq!(code, 0);
    assert_eq!(end(&events)["more"], false);
    let (code, events) = stackforge(cloud, home, dir, &["metrics", "--org", "moreau"]);
    assert_eq!(code, 0);
    assert!(events.iter().any(|e| e["event"] == "metrics"), "{events:?}");
    let (code, events) = stackforge(cloud, home, dir, &["errors", "--cloud"]);
    assert_eq!(code, 0);
    assert_eq!(end(&events)["errors"], 0);
    // An app the Organization does not have, and a run its log does not have.
    let (code, _) = stackforge(cloud, home, dir, &["logs", "lea.nothing", "--cloud"]);
    assert_eq!(code, 1);
    let (code, _) = stackforge(cloud, home, dir, &["logs", "--cloud", "--run", "nothing"]);
    assert_eq!(code, 1);
}

#[test]
fn deploys_an_app_then_rolls_it_back() {
    let mut cloud = Cloud::start();
    let home = tempfile::tempdir().unwrap();
    let work = tempfile::tempdir().unwrap();

    // Made before signing in: the app has no real owner yet.
    let (code, events) = stackforge(
        &cloud,
        home.path(),
        work.path(),
        &["create", "greeter", "--owner", "me"],
    );
    assert_eq!(code, 0);
    assert_eq!(end(&events)["app"], "local.greeter");
    let dir = &work.path().join("greeter");
    std::fs::write(dir.join(".env"), "SECRET=never-sent\n").unwrap();

    login(&mut cloud, home.path());
    // Once signed in, `me` is the person.
    let (code, events) = stackforge(
        &cloud,
        home.path(),
        work.path(),
        &["create", "other", "--owner", "me", "--no-install"],
    );
    assert_eq!(code, 0);
    assert_eq!(end(&events)["app"], "lea.other");

    let (code, events) = stackforge(
        &cloud,
        home.path(),
        dir,
        &[
            "org",
            "create",
            "moreau",
            "--name",
            "Moreau Studio",
            "--admin",
            "claire@moreau.test",
        ],
    );
    assert_eq!(code, 0);
    assert_eq!(end(&events)["status"], "ok");

    let app = "https://greeter-moreau.forgeron.test/";
    assert_eq!(cloud.ask(&format!("get {app}"))["status"], 404);

    let (code, events) = stackforge(&cloud, home.path(), dir, &["deploy", "-m", "first"]);
    assert_eq!(code, 0);
    // The app took its owner's handle, in its source too.
    let owner = events.iter().find(|e| e["event"] == "owner").unwrap();
    assert_eq!(owner["from"], "local.greeter");
    assert_eq!(owner["app"], "lea.greeter");
    let source = std::fs::read_to_string(dir.join("app.ts")).unwrap();
    assert!(source.contains("id: \"lea.greeter\""), "{source}");
    assert_eq!(
        phases(&events),
        [
            "upload:ok",
            "dependencies:ok",
            "analyze:ok",
            "build:ok",
            "seal:ok",
            "check:ok",
            "migrate:ok",
            "install:ok"
        ]
    );
    let done = end(&events);
    assert_eq!(done["address"], app);
    assert_eq!(done["deploy"]["state"], "live");
    assert_eq!(done["deploy"]["version"], "0.1.0");
    let sent = |events: &[Value]| {
        let upload = events.iter().find(|e| e["name"] == "upload").unwrap();
        upload["detail"].as_str().unwrap().to_owned()
    };
    let first = sent(&events);
    // The app answers at its address: it sends a person to sign in.
    let answered = cloud.ask(&format!("get {app}"));
    assert_eq!(answered["status"], 302, "{answered}");

    reads_the_log(&cloud, home.path(), dir);

    // A second version: only package.json goes up. The app keeps its id.
    set_version(dir, "0.1.0", "0.2.0");
    let (code, events) = stackforge(&cloud, home.path(), dir, &["deploy"]);
    assert_eq!(code, 0);
    assert!(!events.iter().any(|e| e["event"] == "owner"));
    assert_eq!(end(&events)["deploy"]["version"], "0.2.0");
    let size = std::fs::metadata(dir.join("package.json")).unwrap().len();
    let second = sent(&events);
    assert!(
        second.ends_with(&format!("({size} B sent)")),
        "{first}, then {second}"
    );

    let (code, events) = stackforge(&cloud, home.path(), dir, &["status"]);
    assert_eq!(code, 0);
    let status = &end(&events)["status"];
    assert_eq!(status["live"]["version"], "0.2.0");
    assert_eq!(status["kept"][0]["version"], "0.1.0");

    let (code, events) = stackforge(&cloud, home.path(), dir, &["rollback", "0.1.0"]);
    assert_eq!(code, 0);
    assert_eq!(end(&events)["deploy"]["kind"], "rollback");
    let (_, events) = stackforge(&cloud, home.path(), dir, &["status"]);
    assert_eq!(end(&events)["status"]["live"]["version"], "0.1.0");

    restores_a_backup(&cloud, home.path(), dir);
    sends_its_mails(&cloud, home.path(), dir);
    has_a_chat_channel(&cloud, home.path(), dir);
    has_an_account_for_text_messages(&cloud, home.path(), dir);
    has_a_domain_of_its_own(&cloud, home.path(), dir, "greeter");

    uses_another_instance(&cloud, home.path(), dir);

    // A version the Organization does not keep: refused, with the server's code.
    let (code, events) = stackforge(&cloud, home.path(), dir, &["rollback", "0.0.1"]);
    assert_eq!(code, 1);
    assert_eq!(end(&events)["code"], "SF7009");

    verifies(&cloud, home.path(), dir);
    tries_a_development_version(&mut cloud, home.path(), dir);

    // The same app on the profile: refused before joining the Developer Program, then built
    // and sealed by Forgeron Cloud, private on the profile. The Marketplace comes after it is
    // public: asking while private is refused.
    let (code, events) = stackforge(&cloud, home.path(), dir, &["publish"]);
    assert_eq!(code, 1);
    assert_eq!(end(&events)["code"], "SF6021");
    let (code, events) = stackforge(
        &cloud,
        home.path(),
        dir,
        &["developer", "join", "--name", "Léa Moreau"],
    );
    assert_eq!(code, 0, "{events:?}");
    let (code, events) = stackforge(
        &cloud,
        home.path(),
        dir,
        &["publish", "-n", "first listing"],
    );
    assert_eq!(code, 0, "{events:?}");
    let published = &end(&events)["submission"];
    assert_eq!(published["state"], "published");
    assert_eq!(published["version"], "0.2.0");
    let (code, events) = stackforge(&cloud, home.path(), dir, &["submit"]);
    assert_eq!(code, 1);
    assert_eq!(end(&events)["code"], "SF6027");
    let (code, events) = stackforge(&cloud, home.path(), dir, &["submissions"]);
    assert_eq!(code, 0);
    assert_eq!(end(&events)["submissions"][0]["state"], "published");
    // Who the Organization vouches for, and its developer mode: the owner's calls.
    let (code, events) = stackforge(&cloud, home.path(), dir, &["org", "developers", "list"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["developers"], serde_json::json!([]));
    let (code, _) = stackforge(
        &cloud,
        home.path(),
        dir,
        &["org", "developers", "add", "@nobody"],
    );
    assert_eq!(code, 1);
    for (set, on) in [("on", true), ("off", false)] {
        let args = ["org", "developer-mode", set];
        let (code, events) = stackforge(&cloud, home.path(), dir, &args);
        assert_eq!(code, 0, "{events:?}");
        assert_eq!(end(&events)["developerMode"]["enabled"], on);
    }
    // Isolation mode: closed to every exceptional permission but those named.
    let args = ["org", "isolation", "on", "--allow", "feature.voice"];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_eq!(code, 0, "{events:?}");
    let isolated = serde_json::json!({ "on": true, "allow": ["feature.voice"] });
    assert_eq!(end(&events)["isolation"], isolated);
    let args = ["org", "isolation", "on", "--allow", "db.read"];
    assert_eq!(stackforge(&cloud, home.path(), dir, &args).0, 1);
    let (code, events) = stackforge(&cloud, home.path(), dir, &["org", "isolation", "off"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["isolation"]["on"], false);
    // An app paused, then running again: the data stays, the owner decides.
    let args = ["org", "pause", "lea.greeter", "-m", "Back on Monday."];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(
        end(&events)["pause"]["paused"]["message"],
        "Back on Monday."
    );
    let args = ["org", "held-mails", "lea.greeter"];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["pause"]["heldMails"], 0);
    let args = ["org", "resume", "lea.greeter"];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_eq!(code, 0, "{events:?}");
    assert!(end(&events)["pause"]["paused"].is_null());
    // Removed once confirmed, listed, then put back with its data.
    let args = ["org", "remove", "lea.greeter"];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_ne!(code, 0, "{events:?}");
    let args = ["org", "remove", "lea.greeter", "--confirm", "lea.greeter"];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_eq!(code, 0, "{events:?}");
    assert!(end(&events)["removal"]["removed"]["until"].is_string());
    let (code, events) = stackforge(&cloud, home.path(), dir, &["org", "removed"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["apps"][0]["app"], "lea.greeter");
    let args = ["org", "put-back", "lea.greeter"];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_eq!(code, 0, "{events:?}");
    let (code, events) = stackforge(&cloud, home.path(), dir, &["org", "removed"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["apps"], serde_json::json!([]));
    let args = ["org", "retention", "lea.greeter"];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["tables"], serde_json::json!([]));
    let (code, events) = stackforge(&cloud, home.path(), dir, &["org", "holds"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["rows"], serde_json::json!([]));
    for (args, days) in [
        (vec!["org", "audit-retention"], serde_json::json!(null)),
        (
            vec!["org", "audit-retention", "--days", "365"],
            serde_json::json!(365),
        ),
        (
            vec!["org", "audit-retention", "--forever"],
            serde_json::json!(null),
        ),
    ] {
        let (code, events) = stackforge(&cloud, home.path(), dir, &args);
        assert_eq!(code, 0, "{events:?}");
        assert_eq!(end(&events)["days"], days);
    }
    // Whoever joined nothing has nothing to copy, nor to erase.
    let nobody = "claire@moreau.test";
    for args in [
        vec!["org", "export-person", nobody],
        vec!["org", "erase-person", nobody],
        vec!["org", "erase-person", nobody, "--confirm", nobody],
    ] {
        let (code, events) = stackforge(&cloud, home.path(), dir, &args);
        assert_ne!(code, 0, "{events:?}");
        let said = format!("{events:?}");
        assert!(said.contains("There is no claire@moreau.test"), "{said}");
    }
    // The Organization joins the Developer Program; Forgeron granted nothing in advance.
    let args = ["developer", "join", "--org", "moreau", "--name", "Moreau"];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["developer"]["handle"], "moreau");
    let (code, events) = stackforge(&cloud, home.path(), dir, &["developer", "clearances"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["clearances"], serde_json::json!([]));
}

/// `stackforge verify`, on the versions deployed by [`deploys_an_app_then_rolls_it_back`].
fn verifies(cloud: &Cloud, home: &Path, dir: &Path) {
    let verify = |args: &[&str]| {
        let args: Vec<&str> = ["verify"].iter().chain(args).copied().collect();
        let (code, events) = stackforge(cloud, home, dir, &args);
        (code, end(&events).clone())
    };

    let (code, seen) = verify(&["lea.greeter@0.2.0"]);
    assert_eq!(code, 0, "{seen}");
    assert_eq!(seen["app"], "lea.greeter");
    assert_eq!(seen["version"], "0.2.0");
    assert_eq!(seen["distribution"], "internal");
    assert_eq!(seen["level"], "developer");
    assert_eq!(seen["publisher"], "lea");
    assert_eq!(seen["signedFor"], "moreau");
    assert_eq!(seen["signer"]["via"], "build-worker");

    // Read by a person: the same, in words.
    let shown = Command::new(BIN)
        .args(["verify", "lea.greeter@0.2.0"])
        .current_dir(dir)
        .env("STACKFORGE_ACCOUNT_URL", &cloud.url)
        .env("STACKFORGE_HOME", home)
        .env_remove("STACKFORGE_ORG")
        .output()
        .unwrap();
    let shown = String::from_utf8_lossy(&shown.stdout).into_owned();
    for said in [
        "@lea, for moreau",
        "Forgeron Cloud, from source",
        "installs only in moreau",
        "Not checked here",
    ] {
        assert!(shown.contains(said), "{shown}");
    }

    // A version not kept, then what is no version at all.
    let (code, seen) = verify(&["lea.greeter@0.0.1"]);
    assert_eq!((code, &seen["code"]), (1, &json!("SF7001")), "{seen}");
    let (code, seen) = verify(&["greeter"]);
    assert_eq!((code, &seen["code"]), (2, &json!("SF0002")), "{seen}");

    // A bundle built here has no seal; changed after its build, it is refused before that.
    let (code, events) = stackforge(cloud, home, dir, &["build", "--out", "built.sfb"]);
    assert_eq!(code, 0, "{events:?}");
    let built = dir.join("built.sfb");
    let (code, seen) = verify(&[built.to_str().unwrap()]);
    assert_eq!((code, &seen["code"]), (1, &json!("SF6002")), "{seen}");

    let mut files = sf_bundle::read_sfb(&built).unwrap();
    files
        .get_mut("manifest.json")
        .expect("a bundle has a manifest")
        .push(b' ');
    let changed = home.join("changed.sfb");
    sf_bundle::pack(&files, &changed).unwrap();
    let (code, seen) = verify(&[changed.to_str().unwrap()]);
    assert_eq!((code, &seen["code"]), (1, &json!("SF2003")), "{seen}");

    // An older trust root than the one known here is never taken.
    let root = home.join("trust-root.json");
    let mut known: Value = serde_json::from_slice(&std::fs::read(&root).unwrap()).unwrap();
    let fresh = known.clone();
    known["version"] = json!(known["version"].as_i64().unwrap() + 1);
    std::fs::write(&root, known.to_string()).unwrap();
    let (code, seen) = verify(&["lea.greeter@0.2.0"]);
    assert_eq!((code, &seen["code"]), (1, &json!("SF6011")), "{seen}");
    std::fs::write(&root, fresh.to_string()).unwrap();
}

/// `stackforge deploy --dev`: built here, sealed by the developer alone, where the owner allows it.
fn tries_a_development_version(cloud: &mut Cloud, home: &Path, dir: &Path) {
    let deploy = ["deploy", "--dev"];
    let (code, events) = stackforge(cloud, home, dir, &deploy);
    assert_eq!((code, &end(&events)["code"]), (1, &json!("SF7009")));

    let (code, events) = stackforge(cloud, home, dir, &["org", "developer-mode", "on"]);
    assert_eq!(code, 0, "{events:?}");
    let (code, events) = stackforge(cloud, home, dir, &deploy);
    assert_eq!(code, 0, "{events:?}");
    let first = end(&events)["deploy"].clone();
    assert_eq!(first["distribution"], "development");
    let version = first["version"].as_str().unwrap().to_owned();
    assert!(version.starts_with("0.2.0-dev."), "{version}");
    assert!(
        !phases(&events).contains(&"dependencies:ok".to_owned()),
        "{events:?}"
    );

    let target = format!("lea.greeter@{version}");
    let (code, events) = stackforge(cloud, home, dir, &["verify", &target]);
    assert_eq!(code, 0, "{events:?}");
    let seen = end(&events);
    assert_eq!(seen["distribution"], "development");
    assert_eq!(seen["publisher"], "lea");
    assert_eq!(seen["signer"]["via"], "workstation");
    assert_eq!(seen["sealedBy"], json!([]));
    let digest = seen["digest"].as_str().unwrap().to_owned();

    // Tried again without touching package.json: a newer version each time.
    let (code, events) = stackforge(cloud, home, dir, &deploy);
    assert_eq!(code, 0, "{events:?}");
    assert_ne!(end(&events)["deploy"]["version"], json!(version));

    // Revoked by Forgeron: `verify` reads the signed list.
    assert_eq!(cloud.ask(&format!("revoke {digest}"))["ok"], true);
    let (code, events) = stackforge(cloud, home, dir, &["verify", &target]);
    assert_eq!((code, &end(&events)["code"]), (1, &json!("SF6005")));
    let (code, events) = stackforge(cloud, home, dir, &["verify", "lea.greeter@0.2.0"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["notChecked"], json!(["record", "clearances"]));
}
