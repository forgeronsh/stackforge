//! `stackforge settings` and `stackforge flags` on a server of this computer.

#![cfg(test)]

use std::path::Path;
use std::process::Command;

use serde_json::{Value, json};
use sf_core::access::SessionPolicy;
use sf_members::Members;

fn run(dir: &Path, args: &[&str]) -> (i32, Value, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_stackforge"))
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
fn an_owner_gives_settings_and_turns_flags() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let state = root.join("state");
    std::fs::create_dir(&state).unwrap();
    let members = Members::file(&state.join("members.sqlite"), SessionPolicy::default()).unwrap();
    let declared = json!({
        "settings": {
            "approval.above": { "module": "shop", "label": "Approve from", "scope": "team", "schema": { "type": "number", "default": 500 }, "required": false },
            "erp.id": { "module": "shop", "label": "Number of the shop", "scope": "instance", "schema": { "type": "string" }, "required": true }
        },
        "flags": { "new.editor": { "module": "shop", "description": "The new editor.", "default": false } }
    });
    members.keep_settings("shop", Some(&declared)).unwrap();

    let (code, found, text) = run(root, &["settings", "shop", "--set", "approval.above=1000"]);
    assert_eq!(code, 0, "{text}");
    assert_eq!(found["settings"][0]["values"][0]["value"], 1000);
    // A number typed for a setting that is a text stays a text.
    let (_, found, text) = run(
        root,
        &["settings", "shop", "--set", "erp.id=0042", "--lock"],
    );
    assert_eq!(found["settings"][1]["values"][0]["value"], "0042", "{text}");
    assert_eq!(found["settings"][1]["values"][0]["locked"], true);
    let (_, found, _) = run(root, &["settings", "shop", "--set", "erp.id=42"]);
    assert_eq!(found["settings"][1]["values"][0]["value"], "42");

    let (code, found, text) = run(
        root,
        &["flags", "shop", "--on", "new.editor", "--percent", "20"],
    );
    assert_eq!(code, 0, "{text}");
    assert_eq!(found["flags"][0]["values"][0]["percent"], 20);
    // Off for everyone is off for good.
    let (_, found, _) = run(root, &["flags", "shop", "--off", "new.editor"]);
    assert_eq!(found["flags"][0]["values"][0]["value"], false);
    assert_eq!(found["flags"][0]["values"][0]["locked"], true);

    for args in [
        ["settings", "shop", "--set", "nope=1"],
        ["settings", "shop", "--set", "approval.above"],
        ["settings", "shop", "--set", "approval.above=many"],
        ["settings", "none", "--set", "approval.above=1"],
    ] {
        let (code, _, text) = run(root, &args);
        assert_ne!(code, 0, "{text}");
    }
    let (code, found, text) = run(root, &["settings", "shop", "--unset", "approval.above"]);
    assert_eq!(code, 0, "{text}");
    assert_eq!(found["settings"][0]["values"], json!([]));
    assert_eq!(members.settings_given("shop").unwrap().len(), 2);
}
