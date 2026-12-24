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
        network: Vec::new(),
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

#[test]
fn a_file_address_is_signed_for_a_file_the_app_accepts() {
    use sf_host::FileUrls;
    let mut host = host(FileLimits::parse("1KB", &["application/pdf".to_owned()]));
    let url = |args: Value| json!({ "op": "blob.url", "resource": "main", "args": args });
    // Without a signer the host hands out nothing.
    let none = host
        .call(&url(json!({ "key": "a.pdf", "method": "PUT" })), true)
        .unwrap_err();
    assert_eq!(none.kind.as_str(), "unavailable");

    host.serve_file_urls(FileUrls::new(
        "http://tasks.localhost:3000",
        b"k".repeat(32),
    ));
    let reply = host
        .call(
            &url(json!({ "key": "a.pdf", "method": "PUT", "content_type": "application/pdf" })),
            true,
        )
        .unwrap();
    assert_eq!(reply["expires_at"], "2026-12-20T09:05:00Z");
    let address = reply["url"].as_str().unwrap();
    assert!(address.starts_with("http://tasks.localhost:3000/_sf/files/"));

    let wrong = host
        .call(
            &url(json!({ "key": "a", "method": "PUT", "content_type": "text/plain" })),
            true,
        )
        .unwrap_err();
    assert_eq!(wrong.kind.as_str(), "constraint_failed");
    let missing = host
        .call(&url(json!({ "key": "nope", "method": "GET" })), true)
        .unwrap_err();
    assert_eq!(missing.kind.as_str(), "precondition_failed");
}
