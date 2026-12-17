//! Phase 1, "hello local", end to end with the real binary: `create` a project from the hello
//! template, `build` it into a .sfb that matches the C1 and C2 JSON Schemas and bundle.json.
//!
//! It needs Bun (the project's runtime). Without Bun it says so and passes: the CI has Bun.

#![cfg(test)]

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::Value;

const BIN: &str = env!("CARGO_BIN_EXE_stackforge");

fn repo() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .canonicalize()
        .unwrap()
}

fn bun_available() -> bool {
    Command::new("bun")
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success())
}

fn stackforge(dir: &Path, args: &[&str]) -> (i32, Vec<Value>) {
    let output = Command::new(BIN)
        .args(args)
        .arg("--json")
        .current_dir(dir)
        .env("STACKFORGE_PACKAGES", repo().join("packages"))
        .output()
        .unwrap();
    let events = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    (output.status.code().unwrap_or(-1), events)
}

fn schema(name: &str) -> jsonschema::Validator {
    let text = std::fs::read_to_string(repo().join("schemas").join(format!("{name}.schema.json")))
        .unwrap();
    jsonschema::validator_for(&serde_json::from_str(&text).unwrap()).unwrap()
}

fn end(events: &[Value]) -> &Value {
    events
        .iter()
        .rev()
        .find(|e| e["event"] == "end")
        .expect("an end event")
}

#[test]
fn create_and_build_the_hello_app() {
    if !bun_available() {
        eprintln!("hello_local: Bun is not installed, skipped");
        return;
    }
    let work = tempfile::tempdir().unwrap();

    // create
    let (code, events) = stackforge(work.path(), &["create", "hello-e2e", "--owner", "me"]);
    assert_eq!(code, 0, "create: {events:#?}");
    assert_eq!(end(&events)["app"], "local.hello-e2e");
    let project = work.path().join("hello-e2e");
    assert!(project.join("node_modules/@stackforge/build").exists());

    // a second create in the same folder is refused: SF0003, exit 1
    let (code, events) = stackforge(work.path(), &["create", "hello-e2e", "--owner", "me"]);
    assert_eq!(code, 1);
    assert!(events.iter().any(|e| e["code"] == "SF0003"), "{events:#?}");

    // build
    let (code, events) = stackforge(&project, &["build"]);
    assert_eq!(code, 0, "build: {events:#?}");
    let done = end(&events);
    let sfb = PathBuf::from(done["bundle"].as_str().unwrap());
    assert!(
        sfb.ends_with(".stackforge/dist/hello-e2e-0.1.0.sfb"),
        "{sfb:?}"
    );
    let files = sf_bundle::read_sfb(&sfb).unwrap();
    let index = sf_bundle::index(&files).unwrap();
    assert!(
        schema("bundle").is_valid(&index),
        "bundle.json against its schema"
    );
    assert_eq!(sf_bundle::verify(&index, &files), vec![]);
    let manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    let errors: Vec<String> = schema("manifest")
        .iter_errors(&manifest)
        .map(|e| e.to_string())
        .collect();
    assert!(
        errors.is_empty(),
        "manifest.json against its schema: {errors:#?}"
    );
    assert_eq!(done["digest"], sf_bundle::digest(&index).unwrap().as_str());
    assert_eq!(done["sealed"], false);

    // the same source builds the same bytes
    let first = std::fs::read(&sfb).unwrap();
    let (code, _) = stackforge(&project, &["build"]);
    assert_eq!(code, 0);
    assert_eq!(
        std::fs::read(&sfb).unwrap(),
        first,
        "a rebuild gives the same .sfb"
    );
}
