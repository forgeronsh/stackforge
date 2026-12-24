//! `stackforge audit export` writes the Local Runtime's log with a signed head, and
//! `stackforge audit verify` checks such a file offline, and finds a change.

#![cfg(test)]

use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use serde_json::{Value, json};
use sf_host::{Clock, Host, Integrity, People, Setup, Storage, TicketBook};

fn stackforge(dir: &Path, args: &[&str]) -> (bool, Vec<Value>) {
    let output = Command::new(env!("CARGO_BIN_EXE_stackforge"))
        .args(args)
        .arg("--json")
        .current_dir(dir)
        .output()
        .unwrap();
    let events = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    (output.status.success(), events)
}

fn end(events: &[Value]) -> &Value {
    events.iter().rev().find(|e| e["event"] == "end").unwrap()
}

#[test]
fn exports_the_dev_log_and_verifies_it_offline() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    std::fs::write(
        root.join("app.ts"),
        "export default app({ id: \"moreau.crm\" });\n",
    )
    .unwrap();
    std::fs::write(root.join("package.json"), "{ \"version\": \"1.0.0\" }\n").unwrap();

    // No log yet: said, not a crash.
    let (ok, _) = stackforge(root, &["audit", "export"]);
    assert!(!ok);

    // What `stackforge dev` leaves: a host folder with two refusals in its log.
    let setup = Setup {
        app_id: "moreau.crm".into(),
        app_version: "1.0.0".into(),
        host_version: "test".into(),
        resources: Vec::new(),
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        vault: None,
        grants: Vec::new(),
        people: People::Local,
        integrity: Integrity::Development,
        clock: Clock::System,
        network: Vec::new(),
    };
    let data = root.join(".stackforge/dev/data");
    let (host, _) = Host::open(
        setup,
        &Storage::Folder(data),
        Arc::new(TicketBook::new()),
        None,
    )
    .unwrap();
    for _ in 0..2 {
        let call = json!({ "op": "email.send", "resource": null, "args": { "to": [{ "email": "a@exemple.fr" }], "subject": "s", "text": "t" } });
        assert!(host.call(&call, true).is_err());
    }
    drop(host);

    let (ok, events) = stackforge(root, &["audit", "export"]);
    assert!(ok, "{events:?}");
    let end_export = end(&events);
    assert_eq!(end_export["events"], 2);
    let key = end_export["key"].as_str().unwrap().to_owned();
    let out = end_export["out"].as_str().unwrap().to_owned();

    let (ok, events) = stackforge(root, &["audit", "verify", &out, "--key", &key]);
    assert!(ok, "{events:?}");
    // A key that starts with `-` is still a value (base64url keys do, one time in 64).
    let (ok, events) = stackforge(
        root,
        &[
            "audit",
            "verify",
            &out,
            "--key",
            "-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        ],
    );
    assert!(!ok);
    assert_eq!(end(&events)["code"], "SF6014", "{events:?}");
    let (ok, events) = stackforge(root, &["audit", "verify", &out, "--key", &key]);
    assert!(ok, "{events:?}");
    assert_eq!(end(&events)["events"], 2);

    // One event changed after the export: refused with SF6014.
    let text = std::fs::read_to_string(&out).unwrap();
    std::fs::write(&out, text.replacen("\"deny\"", "\"allow\"", 1)).unwrap();
    let (ok, events) = stackforge(root, &["audit", "verify", &out]);
    assert!(!ok);
    assert_eq!(end(&events)["code"], "SF6014");
}
