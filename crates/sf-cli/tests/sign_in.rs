//! `stackforge sign-in` on a server of this computer.

#![cfg(test)]

use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};
use sf_core::access::SessionPolicy;
use sf_members::{Company, Members};

fn sign_in(dir: &Path, args: &[&str], secret: &str) -> (i32, Value, String) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_stackforge"))
        .arg("sign-in")
        .args(args)
        .args(["--state", "state", "--json"])
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    // It may end without reading it.
    let _given = child.stdin.take().unwrap().write_all(secret.as_bytes());
    let output = child.wait_with_output().unwrap();
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    let last = serde_json::from_str(text.lines().last().unwrap()).unwrap();
    (output.status.code().unwrap(), last, text)
}

#[test]
fn an_admin_reads_requires_and_removes_the_company_sign_in() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    std::fs::create_dir(root.join("state")).unwrap();
    let file = root.join("state/members.sqlite");
    let members = Members::file(&file, SessionPolicy::default()).unwrap();

    let (code, found, text) = sign_in(root, &[], "");
    assert_eq!((code, &found["company"]), (0, &Value::Null), "{text}");
    let google = ["company", "https://accounts.google.com", "--client-id", "a"];
    let (code, _, text) = sign_in(root, &google, "s3cret");
    assert_ne!(code, 0);
    assert!(text.contains("main domain of your Workspace"), "{text}");
    let (code, _, text) = sign_in(root, &google, "");
    assert_ne!(code, 0);
    assert!(text.contains("stdin"), "{text}");
    assert_ne!(sign_in(root, &["require", "on"], "").0, 0);

    members
        .declare_company(Some(&Company {
            issuer: "https://id.acme.example".into(),
            client_id: "stackforge".into(),
            name: "Acme".into(),
            domain: None,
            by_address: true,
            required: false,
            assistants: false,
            service: json!({}),
            refusal: None,
        }))
        .unwrap();
    let (code, found, text) = sign_in(root, &["require", "on"], "");
    assert_eq!(
        (code, &found["company"]["required"]),
        (0, &json!(true)),
        "{text}"
    );
    assert_eq!(found["company"]["people"], 0);
    let (code, found, text) = sign_in(root, &["assistants", "on"], "");
    let on = &found["company"]["assistants"];
    assert_eq!((code, on), (0, &json!(true)), "{text}");
    let (code, found, _) = sign_in(root, &["remove"], "");
    assert_eq!((code, &found["company"]), (0, &Value::Null));
    assert_eq!(members.company().unwrap(), None);

    let (code, found, text) = sign_in(root, &["directory"], "");
    let token = found["directory_token"].as_str().unwrap();
    assert_eq!((code, text.matches(token).count()), (0, 1), "{text}");
    assert!(members.directory_opens(token, 1).unwrap());
    let (_, found, _) = sign_in(root, &[], "");
    assert_eq!(found["directory"]["people"], 0);
    assert_eq!(found["directory_token"], Value::Null);
    let (_, found, _) = sign_in(root, &["directory", "off"], "");
    assert_eq!(found["directory"], Value::Null);
}
