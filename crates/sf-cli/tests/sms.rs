//! `stackforge sms` on the folder of a server.
#![cfg(test)]

use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};

fn sms(dir: &Path, args: &[&str], stdin: &str) -> (bool, String) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_stackforge"))
        .arg("sms")
        .args(args)
        .args(["--state", ".", "--json"])
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    // A refused argument ends the command before it reads.
    let _closed = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    let output = child.wait_with_output().unwrap();
    (
        output.status.success(),
        String::from_utf8(output.stdout).unwrap(),
    )
}

#[test]
fn an_account_is_connected_limited_and_taken_away() {
    let dir = std::env::temp_dir().join(format!("sf-cli-sms-{}", std::process::id()));
    let _absent = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("apps/billing")).unwrap();
    let account = [
        "--account",
        "sms-ab12345-1",
        "--key",
        "app",
        "--consumer",
        "c",
    ];
    let connect = |sender: &str, country: &str| {
        let who = ["--sender", sender, "--country", country];
        sms(
            &dir,
            &[&["connect", "ovh"][..], &account, &who].concat(),
            "not-a-secret\n",
        )
    };
    let (ok, said) = sms(&dir, &["test", "+33612345678"], "");
    assert!(!ok && said.contains("SF0023"), "{said}");
    assert!(!connect("Moreau", "33").0);
    assert!(!connect("Moreau Toiture", "+33").0);
    let (ok, said) = connect("Moreau", "+33,+32");
    assert!(ok, "{said}");

    assert!(!sms(&dir, &["limit", "50", "--app", "nowhere"], "").0);
    assert!(!sms(&dir, &["limit", "many"], "").0);
    assert!(sms(&dir, &["limit", "50", "--app", "billing"], "").0);
    let (ok, listed) = sms(&dir, &["list"], "");
    assert!(ok && listed.contains("\"connected\":true"), "{listed}");
    assert!(listed.contains("\"limit\":50") && listed.contains("\"apps\":1"));
    assert!(!said.contains("not-a-secret") && !listed.contains("not-a-secret"));

    // Refused here, before anything is asked of the provider.
    let (ok, said) = sms(&dir, &["test", "+447700900000"], "");
    assert!(!ok && said.contains("SF0023"), "{said}");
    assert!(sms(&dir, &["disconnect"], "").0);
    let (ok, listed) = sms(&dir, &["list"], "");
    assert!(ok && listed.contains("\"connected\":false"), "{listed}");
    assert!(listed.contains("\"limit\":50"), "the limits stay");
    std::fs::remove_dir_all(&dir).unwrap();
}
