//! `stackforge deploy`, `status` and `rollback` against Forgeron Cloud running on this computer
//! (workerd, `packages/provider-cloudflare/test/deploy-cloud.ts`): the real binary logs in by the
//! device flow, creates an Organization, deploys an app (Forgeron Cloud builds and seals it, the
//! CLI seals it in turn), deploys a second version sending only what changed, says what is live,
//! and goes back to the version before.
//!
//! It needs Bun and the workspace's packages (workerd among them), as the CI has: it never skips.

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

/// The project of the app `lea.notes` at `version`.
fn project(cloud: &mut Cloud, dir: &Path, version: &str) {
    std::fs::write(
        dir.join("app.ts"),
        format!("export default app({{ id: \"lea.notes\", version: \"{version}\" }});\n"),
    )
    .unwrap();
    std::fs::write(
        dir.join("package.json"),
        format!("{{\"name\":\"notes\",\"version\":\"{version}\"}}\n"),
    )
    .unwrap();
    std::fs::write(dir.join("bun.lock"), "{}\n").unwrap();
    std::fs::write(dir.join(".env"), "SECRET=never-sent\n").unwrap();
    let bundle = dir.join("bundle.sfb");
    assert_eq!(
        cloud.ask(&format!("bundle {version} {}", bundle.display()))["written"],
        bundle.display().to_string()
    );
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

/// `org backup` with 1.0.0 live, a change (1.1.0 again), then `org restore`.
fn restores_a_backup(cloud: &Cloud, home: &Path, dir: &Path) {
    let live = || {
        let (_, events) = stackforge(cloud, home, dir, &["status"]);
        end(&events)["status"]["live"]["version"].clone()
    };
    let (code, events) = stackforge(cloud, home, dir, &["org", "backup", "moreau"]);
    assert_eq!(code, 0);
    let key = end(&events)["backup"].as_str().unwrap().to_owned();
    let (code, _) = stackforge(cloud, home, dir, &["rollback", "1.1.0"]);
    assert_eq!(code, 0);
    assert_eq!(live(), "1.1.0");

    // Without the handle said twice, nothing leaves this computer.
    let (code, events) = stackforge(cloud, home, dir, &["org", "restore", "moreau", &key]);
    assert_eq!(code, 1, "{events:?}");
    assert_eq!(live(), "1.1.0");

    let restore = ["org", "restore", "moreau", &key, "--confirm", "moreau"];
    let (code, events) = stackforge(cloud, home, dir, &restore);
    assert_eq!(code, 0);
    assert_eq!(end(&events)["apps"], 1);
    assert_eq!(live(), "1.0.0");
    let before = end(&events)["before"].clone();
    let (_, events) = stackforge(cloud, home, dir, &["org", "backups", "moreau"]);
    let backups = &end(&events)["backups"];
    assert_eq!(backups[0]["key"], before);
    assert_eq!(backups[1]["key"], key.as_str());
}

#[test]
fn deploys_an_app_then_rolls_it_back() {
    let mut cloud = Cloud::start();
    let home = tempfile::tempdir().unwrap();
    let work = tempfile::tempdir().unwrap();
    let dir = work.path();
    login(&mut cloud, home.path());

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

    let app = "https://notes-moreau.forgeron.test/";
    assert_eq!(cloud.ask(&format!("get {app}"))["status"], 404);

    project(&mut cloud, dir, "1.0.0");
    let (code, events) = stackforge(&cloud, home.path(), dir, &["deploy", "-m", "first"]);
    assert_eq!(code, 0);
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
    assert_eq!(done["deploy"]["version"], "1.0.0");
    let upload = events.iter().find(|e| e["name"] == "upload").unwrap();
    assert!(
        upload["detail"].as_str().unwrap().starts_with("4 files"),
        ".env is never sent: {upload}"
    );
    // The app answers at its address: it sends a person to sign in.
    let answered = cloud.ask(&format!("get {app}"));
    assert_eq!(answered["status"], 302, "{answered}");

    // A second version: only app.ts, package.json and the bundle go up.
    project(&mut cloud, dir, "1.1.0");
    let (code, events) = stackforge(&cloud, home.path(), dir, &["deploy"]);
    assert_eq!(code, 0);
    assert_eq!(end(&events)["deploy"]["version"], "1.1.0");
    let upload = events.iter().find(|e| e["name"] == "upload").unwrap();
    assert!(
        !upload["detail"].as_str().unwrap().contains("(0 B sent)")
            && upload["detail"].as_str().unwrap().starts_with("4 files"),
        "{upload}"
    );

    let (code, events) = stackforge(&cloud, home.path(), dir, &["status"]);
    assert_eq!(code, 0);
    let status = &end(&events)["status"];
    assert_eq!(status["live"]["version"], "1.1.0");
    assert_eq!(status["kept"][0]["version"], "1.0.0");

    let (code, events) = stackforge(&cloud, home.path(), dir, &["rollback", "1.0.0"]);
    assert_eq!(code, 0);
    assert_eq!(end(&events)["deploy"]["kind"], "rollback");
    let (_, events) = stackforge(&cloud, home.path(), dir, &["status"]);
    assert_eq!(end(&events)["status"]["live"]["version"], "1.0.0");

    restores_a_backup(&cloud, home.path(), dir);

    // A version the Organization does not keep: refused, with the server's code.
    let (code, events) = stackforge(&cloud, home.path(), dir, &["rollback", "0.1.0"]);
    assert_eq!(code, 1);
    assert_eq!(end(&events)["code"], "SF7009");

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
    assert_eq!(published["version"], "1.1.0");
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
    // The Organization joins the Developer Program; Forgeron granted nothing in advance.
    let args = ["developer", "join", "--org", "moreau", "--name", "Moreau"];
    let (code, events) = stackforge(&cloud, home.path(), dir, &args);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["developer"]["handle"], "moreau");
    let (code, events) = stackforge(&cloud, home.path(), dir, &["developer", "clearances"]);
    assert_eq!(code, 0, "{events:?}");
    assert_eq!(end(&events)["clearances"], serde_json::json!([]));
}
