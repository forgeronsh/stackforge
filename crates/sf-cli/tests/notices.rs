//! `stackforge mail notices` on the folder of a server.
#![cfg(test)]

use std::path::Path;
use std::process::Command;

fn notices(dir: &Path, args: &[&str]) -> (bool, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_stackforge"))
        .args(["mail", "notices", "--state", ".", "--json"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    (
        output.status.success(),
        String::from_utf8(output.stdout).unwrap(),
    )
}

#[test]
fn an_admin_imposes_when_the_mails_leave() {
    let dir = std::env::temp_dir().join(format!("sf-cli-notices-{}", std::process::id()));
    let _absent = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("apps/billing")).unwrap();
    let late = ["--app", "billing", "--message", "payment.late"];
    let (ok, said) = notices(&dir, &[&["now"][..], &late].concat());
    assert!(ok && said.contains("\"choices\":1"), "{said}");
    assert!(!notices(&dir, &["now", "--app", "nowhere"]).0);
    assert!(!notices(&dir, &["later"]).0);
    assert!(!notices(&dir, &["now", "--message", "payment.late"]).0);
    let (ok, said) = notices(&dir, &[]);
    assert!(ok && said.contains("payment.late"), "{said}");
    let (ok, said) = notices(&dir, &[&["default"][..], &late].concat());
    assert!(ok && said.contains("\"choices\":0"), "{said}");
    std::fs::remove_dir_all(&dir).unwrap();
}
