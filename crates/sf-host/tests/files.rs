//! The Local Runtime refuses the files that Forgeron Cloud refuses: over the size declared, or of
//! a type the app did not declare.

#![cfg(test)]

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use sf_core::host::ResourceKind;
use sf_host::{Clock, FileLimits, Host, Integrity, People, Resource, Setup, Storage, TicketBook};

fn host(files: Option<FileLimits>) -> Host {
    host_at(files, &Storage::Memory, "2026-12-20T09:00:00Z")
}

fn host_at(files: Option<FileLimits>, storage: &Storage, now: &str) -> Host {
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
        clock: Clock::Fixed(now.into()),
        network: Vec::new(),
        vault: None,
    };
    Host::open(setup, storage, Arc::new(TicketBook::new()), None)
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

const MIB: usize = 1024 * 1024;
const PART: usize = 8 * MIB;

fn bytes(size: usize) -> Vec<u8> {
    (0..size)
        .map(|i| u8::try_from((i * 7 + (i >> 12)) % 251).unwrap())
        .collect()
}

fn open_upload(host: &Host, args: Value) -> String {
    let call = json!({ "op": "blob.upload", "resource": "main", "args": args });
    let reply = host.call(&call, true).unwrap();
    reply["upload"]["id"].as_str().unwrap().to_owned()
}

fn send(host: &Host, id: &str, part: usize, body: &[u8]) {
    let mut incoming = host.begin_part(id, part as u64, body.len() as u64).unwrap();
    for piece in body.chunks(300_000) {
        incoming.write(piece).unwrap();
    }
    host.end_part(&incoming).unwrap();
}

fn read(host: &Host, key: &str, range: Option<Value>) -> Vec<u8> {
    use base64::Engine as _;
    let mut args = json!({ "key": key });
    if let Some(range) = range {
        args["range"] = range;
    }
    let call = json!({ "op": "blob.get", "resource": "main", "args": args });
    let reply = host.call(&call, true).unwrap();
    base64::engine::general_purpose::STANDARD
        .decode(reply["body"].as_str().unwrap())
        .unwrap()
}

fn on_disk(dir: &std::path::Path) -> usize {
    std::fs::read_dir(dir.join("files")).map_or(0, Iterator::count)
}

#[test]
fn a_big_file_goes_on_after_a_restart_and_replaces_the_old_one_when_it_is_whole() {
    let dir = tempfile::tempdir().unwrap();
    let storage = Storage::Folder(dir.path().to_owned());
    let whole = bytes(2 * PART + 5);
    let id = {
        let host = host_at(None, &storage, "2026-12-20T09:00:00Z");
        host.call(&put("old", "text/plain"), true).unwrap();
        let id = open_upload(&host, json!({ "key": "a", "size": whole.len() }));
        // In any order; the second one is cut and does not count.
        send(&host, &id, 3, &whole[2 * PART..]);
        send(&host, &id, 1, &whole[..PART]);
        let mut cut = host.begin_part(&id, 2, PART as u64).unwrap();
        cut.write(&whole[PART..PART + 10]).unwrap();
        assert!(
            host.begin_part(&id, 2, PART as u64).is_err(),
            "sent twice at once"
        );
        assert_eq!(
            host.end_part(&cut).unwrap_err().kind.as_str(),
            "malformed_call"
        );
        id
    };

    let host = host_at(None, &storage, "2026-12-20T10:00:00Z");
    let state = host.upload_status(&id).unwrap().unwrap();
    assert_eq!(state["received"], json!([1, 3]));
    let early = host.complete_upload(&id).unwrap_err();
    assert_eq!(early.kind.as_str(), "precondition_failed");
    assert_eq!(read(&host, "a", None), b"old");

    send(&host, &id, 2, &whole[PART..2 * PART]);
    let object = host.complete_upload(&id).unwrap();
    assert_eq!(object["size"], whole.len());
    assert!(object["etag"].as_str().unwrap().ends_with("-3"));
    assert_eq!(host.complete_upload(&id).unwrap(), object);
    let around = json!({ "offset": PART - 4, "length": 8 });
    assert_eq!(read(&host, "a", Some(around)), whole[PART - 4..PART + 4]);
    // More than a call carries is read by ranges.
    let all = json!({ "op": "blob.get", "resource": "main", "args": { "key": "a" } });
    assert_eq!(
        host.call(&all, true).unwrap_err().kind.as_str(),
        "too_large"
    );
    // The old bytes are gone from the disk, and a delete takes the new ones.
    assert_eq!(on_disk(dir.path()), 1);
    let delete = json!({ "op": "blob.delete", "resource": "main", "args": { "keys": ["a"] } });
    host.call(&delete, true).unwrap();
    assert_eq!(on_disk(dir.path()), 0);
}

#[test]
fn an_expired_upload_leaves_nothing_on_the_disk() {
    let dir = tempfile::tempdir().unwrap();
    let storage = Storage::Folder(dir.path().to_owned());
    let host = host_at(None, &storage, "2026-12-20T09:00:00Z");
    let id = open_upload(&host, json!({ "key": "a", "expires_seconds": 3600 }));
    send(&host, &id, 1, b"half");
    drop(host);
    let host = host_at(None, &storage, "2026-12-20T10:00:01Z");
    assert_eq!(host.upload_status(&id).unwrap(), None);
    assert!(host.begin_part(&id, 2, 1).is_err());
    assert_eq!(on_disk(dir.path()), 1);
    open_upload(&host, json!({ "key": "b" }));
    assert_eq!(on_disk(dir.path()), 1);
}

#[test]
fn an_upload_of_unknown_size_is_held_to_the_limit_of_the_app() {
    let host = host(FileLimits::parse("10MB", &["video/*".to_owned()]));
    let id = open_upload(&host, json!({ "key": "a", "content_type": "video/mp4" }));
    send(&host, &id, 1, &bytes(PART));
    let over = host.begin_part(&id, 2, PART as u64).err().unwrap();
    assert_eq!(over.kind.as_str(), "too_large");
    send(&host, &id, 2, b"end");
    assert_eq!(host.complete_upload(&id).unwrap()["size"], PART + 3);
    let known = json!({ "op": "blob.upload", "resource": "main",
        "args": { "key": "a", "size": 11 * MIB, "content_type": "video/mp4" } });
    assert_eq!(
        host.call(&known, true).unwrap_err().kind.as_str(),
        "too_large"
    );
}

#[test]
fn files_kept_in_the_database_before_stay_readable() {
    let dir = tempfile::tempdir().unwrap();
    rusqlite::Connection::open(dir.path().join("host.sqlite"))
        .unwrap()
        .execute_batch(
            "CREATE TABLE blob (resource TEXT NOT NULL, key TEXT NOT NULL, body BLOB NOT NULL, content_type TEXT, metadata TEXT NOT NULL, uploaded_at TEXT NOT NULL, etag TEXT NOT NULL, PRIMARY KEY (resource, key));
             INSERT INTO blob VALUES ('main', 'a', x'68656c6c6f', 'text/plain', '{}', '2026-12-01T00:00:00Z', 'e');",
        )
        .unwrap();
    let host = host_at(
        None,
        &Storage::Folder(dir.path().to_owned()),
        "2026-12-20T09:00:00Z",
    );
    assert_eq!(
        read(&host, "a", Some(json!({ "offset": 1, "length": 3 }))),
        b"ell"
    );
    let head = json!({ "op": "blob.head", "resource": "main", "args": { "key": "a" } });
    assert_eq!(host.call(&head, true).unwrap()["object"]["size"], 5);
    host.call(&put("new", "text/plain"), true).unwrap();
    assert_eq!(read(&host, "a", None), b"new");
}
