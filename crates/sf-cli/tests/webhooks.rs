//! `stackforge webhooks` on a server of this computer.

#![cfg(test)]

use std::path::Path;
use std::process::Command;

use serde_json::{Value, json};
use sf_core::access::SessionPolicy;
use sf_members::Members;

fn webhooks(dir: &Path, args: &[&str]) -> (i32, Value, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_stackforge"))
        .arg("webhooks")
        .args(args)
        .args(["--state", "state", "--json"])
        .current_dir(dir)
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    let last = serde_json::from_str(text.lines().last().unwrap()).unwrap();
    (output.status.code().unwrap(), last, text)
}

#[test]
fn an_owner_sends_the_events_of_an_app_somewhere_and_stops() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let state = root.join("state");
    std::fs::create_dir(&state).unwrap();
    let members = Members::file(&state.join("members.sqlite"), SessionPolicy::default()).unwrap();
    members
        .keep_webhook_events("crm", &["deal.won".into(), "deal.lost".into()])
        .unwrap();

    let to = "https://hooks.example.com/crm";
    let (code, found, text) = webhooks(root, &["add", "crm", to, "deal.won"]);
    assert_eq!(code, 0, "{text}");
    let id = found["id"].as_str().unwrap().to_owned();
    let secret = found["secret"].as_str().unwrap().to_owned();
    assert!(secret.starts_with("whsec_"));
    assert_eq!(
        members.webhooks_listening("crm", "deal.won").unwrap(),
        [id.as_str()]
    );

    // Listed, its secret never shown again.
    let (_, found, text) = webhooks(root, &[]);
    assert_eq!(found["webhooks"][0]["url"], to);
    assert!(!text.contains(&secret), "{text}");

    for (args, why) in [
        (["add", "crm", to, "deal.opened"], "does not send the event"),
        (
            ["add", "crm", "http://10.0.0.8/", "deal.won"],
            "https addresses only",
        ),
    ] {
        let (code, _, text) = webhooks(root, &args);
        assert_eq!(code, 1);
        assert!(text.contains(why), "{text}");
    }

    let (_, found, _) = webhooks(root, &["new-secret", &id]);
    assert_ne!(found["secret"], json!(secret));
    let (_, found, _) = webhooks(root, &["stop", &id]);
    assert_eq!(found["webhooks"][0]["stopped"], "admin");
    let (_, found, _) = webhooks(root, &["remove", &id]);
    assert_eq!(found["webhooks"], json!([]));
}
