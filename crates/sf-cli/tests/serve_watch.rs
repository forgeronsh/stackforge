//! `stackforge serve --watch` with the real binary: an edited app is built again and served on
//! the same port; one that does not build, or whose migration is refused, leaves the version
//! that works.
//!
//! It needs Bun, as the CI has: it never skips.

#![cfg(test)]
#![cfg(unix)]

#[expect(dead_code, reason = "this test calls no action of the app")]
mod common;

use std::net::TcpStream;
use std::time::Duration;

use common::{DevProcess, stackforge};

#[test]
fn an_edited_app_is_served_again() {
    let work = tempfile::tempdir().unwrap();
    let (code, events) = stackforge(work.path(), &["create", "hello-watch", "--owner", "me"]);
    assert_eq!(code, 0, "create: {events:#?}");
    let project = work.path().join("hello-watch");
    let mut server = DevProcess::spawn(
        work.path(),
        &[
            "serve",
            "hello-watch",
            "--admin",
            "camille@acme.test",
            "--port",
            "0",
            "--watch",
            "--json",
        ],
    );
    let url = server.ready_url(Duration::from_secs(120));
    let answers = || TcpStream::connect(url.trim_start_matches("http://")).is_ok();
    assert!(answers());
    let soon = Duration::from_secs(60);

    // A good edit: served, on the same port.
    let action = project.join("modules/greetings/actions/say-hello.action.ts");
    let source = std::fs::read_to_string(&action).unwrap();
    std::fs::write(&action, source.replace("Hello, ${name}!", "Hi, ${name}!")).unwrap();
    let reloaded = server.wait("the reload", soon, |e| e["kind"] == "reloaded");
    assert_eq!(reloaded["apps"][0], "hello-watch", "{reloaded}");
    assert!(answers());
    let bundles = work.path().join(".stackforge/serve/bundles");
    let next = std::fs::read_to_string(bundles.join("hello-watch.next/worker/index.js")).unwrap();
    assert!(next.contains("Hi, "), "the new version is the one built");

    // An app that does not parse: said, and the version before still answers.
    std::fs::write(&action, "export const = ;").unwrap();
    server.wait("the error", soon, |e| e["code"] == "SF1024");
    assert!(answers());
    std::fs::write(&action, &source).unwrap();
    server.wait("the repair", soon, |e| e["kind"] == "reloaded");

    // A migration that does not run is refused by the build.
    let bad = project.join("migrations/20261231000000_bad.sql");
    std::fs::write(&bad, "INSERT INTO nowhere VALUES (1);").unwrap();
    server.wait("the bad migration", soon, |e| e["code"] == "SF1029");
    assert!(answers());
    std::fs::remove_file(&bad).unwrap();
    server.wait("its repair", soon, |e| e["kind"] == "reloaded");

    // A migration edited after it ran builds, and the data refuses it: the server goes back to
    // the version before.
    let applied = project.join("migrations/20261217000000_greetings.sql");
    let mut sql = std::fs::read_to_string(&applied).unwrap();
    sql.push_str("\nCREATE TABLE extra (id TEXT PRIMARY KEY);\n");
    std::fs::write(&applied, &sql).unwrap();
    let refused = server.wait("the refusal", soon, |e| {
        e["kind"] == "error" || e["kind"] == "reloaded"
    });
    assert_eq!(refused["running"], true, "{refused}");
    // Refused again: the version that serves was not built over by the first refusal.
    sql.push_str("\nCREATE TABLE more (id TEXT PRIMARY KEY);\n");
    std::fs::write(&applied, &sql).unwrap();
    let refused = server.wait("the second refusal", soon, |e| {
        e["kind"] == "error" || e["kind"] == "reloaded"
    });
    assert_eq!(refused["running"], true, "{refused}");
    assert!(answers());
    server.stop();
}
