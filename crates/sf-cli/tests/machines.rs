//! `stackforge machines` on a server of this computer.

#![cfg(test)]

use std::path::Path;
use std::process::Command;

use serde_json::Value;
use sf_core::access::{AppAccess, SessionPolicy};
use sf_members::Members;

fn machines(dir: &Path, args: &[&str]) -> (i32, Value, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_stackforge"))
        .arg("machines")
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
fn an_admin_gives_a_program_a_key_and_takes_it_back() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    assert_eq!(machines(root, &[]).0, 1);
    let state = root.join("state");
    std::fs::create_dir(&state).unwrap();
    let members = Members::file(&state.join("members.sqlite"), SessionPolicy::default()).unwrap();
    members.install_app("notes", &AppAccess::default()).unwrap();

    let (code, found, text) = machines(root, &["create", "nightly", "notes=read,write"]);
    assert_eq!(code, 0, "{text}");
    let key = found["key"]["key"].as_str().unwrap().to_owned();
    let made = found["machines"][0]["created"].as_i64().unwrap();
    let holder = members.holder(&key, "notes", made).unwrap().unwrap();
    assert_eq!(holder.levels, ["read", "write"]);

    // Listed, never shown again.
    let (_, found, text) = machines(root, &[]);
    assert!(!text.contains(&key), "{text}");
    let id = found["machines"][0]["keys"][0]["id"].as_str().unwrap();

    let (code, _, text) = machines(root, &["access", "nightly", "notes=fly"]);
    assert_eq!(code, 1);
    assert!(text.contains("no access level fly"), "{text}");
    let (_, found, _) = machines(root, &["access", "nightly", "notes="]);
    assert_eq!(found["machines"][0]["access"], serde_json::json!({}));

    let (code, _, text) = machines(root, &["trust", "nightly", "--github", "acme"]);
    assert_eq!(code, 1);
    assert!(text.contains("not a repository"), "{text}");
    let (code, _, text) = machines(root, &["end-trust", "nightly", "trs_x"]);
    assert_eq!(code, 1);
    assert!(text.contains("does not trust trs_x"), "{text}");

    assert_eq!(machines(root, &["end-key", "nightly", id]).0, 0);
    assert!(members.holder(&key, "notes", made).unwrap().is_none());
}
