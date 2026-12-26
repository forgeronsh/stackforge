//! `stackforge chat` on the folder of a server.
#![cfg(test)]

use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};

fn chat(dir: &Path, args: &[&str], stdin: &str) -> (bool, String) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_stackforge"))
        .arg("chat")
        .args(args)
        .args(["--app", "billing", "--state", ".", "--json"])
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    // A refused name ends the command before it reads.
    let _closed = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    let output = child.wait_with_output().unwrap();
    (
        output.status.success(),
        String::from_utf8(output.stdout).unwrap(),
    )
}

#[test]
fn a_channel_is_connected_listed_and_taken_away() {
    let dir = std::env::temp_dir().join(format!("sf-cli-chat-{}", std::process::id()));
    let _absent = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    assert!(!chat(&dir, &["list"], "").0, "no such app");
    std::fs::create_dir_all(dir.join("apps/billing")).unwrap();

    let teams = "https://d.1.environment.api.powerplatform.com/powerautomate/x?sig=hidden\n";
    assert!(!chat(&dir, &["connect", "Sales"], teams).0);
    assert!(!chat(&dir, &["connect", "sales"], "https://example.com/\n").0);
    let (ok, said) = chat(&dir, &["connect", "sales"], teams);
    assert!(ok, "{said}");
    let (ok, listed) = chat(&dir, &["list"], "");
    assert!(
        ok && listed.contains("\"teams\"") && listed.contains("\"channels\":1"),
        "{listed}"
    );
    assert!(!said.contains("hidden") && !listed.contains("hidden"));

    assert!(chat(&dir, &["disconnect", "sales"], "").0);
    let (ok, said) = chat(&dir, &["test", "sales"], "");
    assert!(!ok && said.contains("SF0022"), "{said}");
    std::fs::remove_dir_all(&dir).unwrap();
}
