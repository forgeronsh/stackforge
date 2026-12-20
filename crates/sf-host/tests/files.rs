//! The Local Runtime refuses the files that Forgeron Cloud refuses: over the size declared, or of
//! a type the app did not declare.

#![cfg(test)]

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use sf_core::host::ResourceKind;
use sf_host::{Clock, FileLimits, Host, Integrity, People, Resource, Setup, Storage, TicketBook};

fn host(files: Option<FileLimits>) -> Host {
    let mut blob = Resource::new(ResourceKind::Blob, "main");
    blob.files = files;
    let setup = Setup {
        app_id: "lea.todo".into(),
        app_version: "0.3.0".into(),
        host_version: "test".into(),
        resources: vec![blob],
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        grants: Vec::new(),
        people: People::Local,
        integrity: Integrity::Official,
        clock: Clock::Fixed("2026-12-20T09:00:00Z".into()),
        vault: None,
    };
    Host::open(setup, &Storage::Memory, Arc::new(TicketBook::new()), None)
        .unwrap()
        .0
}

fn put(text: &str, content_type: &str) -> Value {
    use base64::Engine as _;
    json!({ "op": "blob.put", "resource": "main", "args": {
        "key": "a", "content_type": content_type,
        "body": base64::engine::general_purpose::STANDARD.encode(text),
    } })
}

#[test]
fn files_follow_the_limits_of_the_manifest() {
    let limits = FileLimits::parse("1KB", &["image/*".to_owned()]);
    let host = host(limits);
    assert!(host.call(&put("ok", "image/png"), true).is_ok());
    let big = host
        .call(&put(&"x".repeat(1025), "image/png"), true)
        .unwrap_err();
    assert_eq!(big.kind.as_str(), "too_large");
    let wrong = host.call(&put("hi", "text/plain"), true).unwrap_err();
    assert_eq!(wrong.kind.as_str(), "constraint_failed");
}

#[test]
fn an_app_without_limits_keeps_any_file() {
    assert!(host(None).call(&put("hi", "text/plain"), true).is_ok());
}
