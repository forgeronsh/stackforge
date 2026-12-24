//! A development version lives 7 days (C9): expired, it stops answering, its data kept.

#![cfg(test)]

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::json;
use sf_core::host::ResourceKind;
use sf_host::{Clock, Host, Integrity, People, Resource, Setup, Storage, TicketBook};

fn host(now: &str, storage: &Storage) -> Host {
    let setup = Setup {
        app_id: "lea.todo".into(),
        app_version: "0.3.0-dev".into(),
        host_version: "test".into(),
        resources: vec![Resource::new(ResourceKind::Kv, "main")],
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        vault: None,
        grants: Vec::new(),
        people: People::Local,
        integrity: Integrity::Official,
        clock: Clock::Fixed(now.into()),
        network: Vec::new(),
    };
    let (mut host, _) = Host::open(setup, storage, Arc::new(TicketBook::new()), None).unwrap();
    host.expire_at("2026-12-24T09:00:00Z");
    host
}

#[test]
fn an_expired_development_version_no_longer_answers_and_keeps_its_data() {
    let dir = tempfile::tempdir().unwrap();
    let storage = Storage::Folder(dir.path().to_path_buf());
    let put =
        json!({ "op": "kv.put", "resource": "main", "args": { "key": "a", "value": "kept" } });
    let get = json!({ "op": "kv.get", "resource": "main", "args": { "key": "a" } });

    let before = host("2026-12-23T09:00:00Z", &storage);
    before.call(&put, true).unwrap();
    drop(before);

    let after = host("2026-12-24T09:00:00Z", &storage);
    let error = after.call(&get, true).unwrap_err();
    assert_eq!(error.kind.as_str(), "permission_denied");
    assert!(error.message.contains("SF6009"), "{}", error.message);
    let audit = after.audit().unwrap();
    let last = audit.last().unwrap();
    assert_eq!(last.0["op"], "kv.get");
    assert_eq!(last.0["decision"], "deny");
    drop(after);

    // The next version (no expiry) finds the data.
    let setup = Setup {
        app_id: "lea.todo".into(),
        app_version: "0.4.0-dev".into(),
        host_version: "test".into(),
        resources: vec![Resource::new(ResourceKind::Kv, "main")],
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        vault: None,
        grants: Vec::new(),
        people: People::Local,
        integrity: Integrity::Official,
        clock: Clock::Fixed("2026-12-24T09:00:00Z".into()),
        network: Vec::new(),
    };
    let (next, _) = Host::open(setup, &storage, Arc::new(TicketBook::new()), None).unwrap();
    assert_eq!(next.call(&get, true).unwrap()["value"], "kept");
}
