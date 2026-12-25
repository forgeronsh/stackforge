//! `stackforge ai` on a server of this computer.

#![cfg(test)]

use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::Value;

fn ai(dir: &Path, args: &[&str], stdin: &str) -> (i32, String) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_stackforge"))
        .arg("ai")
        .args(args)
        .args(["--state", "state", "--json"])
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(stdin.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    (output.status.code().unwrap(), text)
}

fn settings(text: &str) -> Value {
    let last: Value = serde_json::from_str(text.lines().last().unwrap()).unwrap();
    last["settings"].clone()
}

#[test]
fn an_admin_sets_up_the_ai_of_a_server() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    assert_eq!(ai(root, &[], "").0, 1);
    std::fs::create_dir(root.join("state")).unwrap();

    let source = ["source", "claude", "--api", "anthropic", "--key-stdin"];
    let (code, text) = ai(root, &source, "k-fake\n");
    assert_eq!(code, 0, "{text}");
    assert_eq!(settings(&text)["sources"][0]["key_set"], true);
    assert!(!text.contains("k-fake"), "{text}");
    // Changed without its key, it keeps the one it has.
    let (_, text) = ai(
        root,
        &["source", "claude", "--api", "anthropic", "--europe"],
        "",
    );
    assert_eq!(settings(&text)["sources"][0]["key_set"], true);
    assert_eq!(settings(&text)["sources"][0]["europe"], true);

    assert_eq!(ai(root, &["model", "fast", "gone", "x"], "").0, 1);
    let fast = ["model", "fast", "claude", "own-model", "--price", "1,5"];
    let (code, text) = ai(root, &fast, "");
    assert_eq!(code, 0, "{text}");
    assert_eq!(settings(&text)["models"][0]["price"]["output"], 5_000_000);

    let budget = ["budget", "--organization", "12.50", "--only", "writer=2"];
    let (_, text) = ai(root, &budget, "");
    let budgets = settings(&text)["budgets"].clone();
    assert_eq!(budgets["organization"]["cost_micros"], 12_500_000);
    assert_eq!(budgets["apps"]["writer"]["cost_micros"], 2_000_000);
    assert_eq!(ai(root, &["budget"], "").0, 1);

    let (_, text) = ai(root, &["on"], "");
    assert_eq!(settings(&text)["enabled"], true);
    let (_, text) = ai(root, &["source", "claude", "--rm"], "");
    assert_eq!(settings(&text)["sources"].as_array().unwrap().len(), 0);
    assert_eq!(settings(&text)["models"].as_array().unwrap().len(), 0);
    assert_eq!(ai(root, &["--month", "december"], "").0, 1);
}
