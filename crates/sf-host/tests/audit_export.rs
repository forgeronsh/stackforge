//! The audit log leaves the host as a file that anyone checks offline: the chain whole, its end
//! the head the instance key signed (C9, Integrity; `stackforge audit verify`).

#![cfg(test)]

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use sf_host::{
    Clock, ExportProblem, Host, HostEvent, InstanceKey, Integrity, People, Setup, Storage,
    TicketBook, verify_export,
};

const KEY: [u8; 32] = [42; 32];

fn setup(integrity: Integrity) -> Setup {
    Setup {
        app_id: "moreau.crm".into(),
        app_version: "1.0.0".into(),
        host_version: "test".into(),
        resources: Vec::new(),
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        vault: None,
        grants: Vec::new(),
        people: People::Local,
        integrity,
        clock: Clock::Fixed("2026-12-17T09:00:00Z".into()),
        network: Vec::new(),
    }
}

/// A host whose log holds three refusals (no grant for email.send).
fn host_with_three_events(storage: &Storage, integrity: Integrity) -> Host {
    let (host, _) =
        Host::open(setup(integrity), storage, Arc::new(TicketBook::new()), None).unwrap();
    for _ in 0..3 {
        let call = json!({ "op": "email.send", "resource": null, "args": { "to": [{ "email": "a@exemple.fr" }], "subject": "s", "text": "t" } });
        assert!(host.call(&call, true).is_err());
    }
    host
}

fn ndjson(lines: &[Value]) -> String {
    lines.iter().map(|l| format!("{l}\n")).collect()
}

#[test]
fn an_export_verifies_offline_and_says_what_it_covers() {
    let host = host_with_three_events(&Storage::Memory, Integrity::Official);
    let key = InstanceKey::from_bytes(KEY);
    let lines = host.export_audit("inst-moreau-1", &key).unwrap();
    assert_eq!(lines.len(), 4);
    let summary = verify_export(&ndjson(&lines), Some(&key.public())).unwrap();
    assert_eq!(summary.size, 3);
    assert_eq!(summary.app_id, "moreau.crm");
    assert_eq!(summary.host, "inst-moreau-1");
    assert_eq!(summary.head.as_deref(), lines[2]["hash"].as_str());
}

#[test]
fn any_change_after_the_head_was_signed_is_found() {
    let host = host_with_three_events(&Storage::Memory, Integrity::Official);
    let key = InstanceKey::from_bytes(KEY);
    let lines = host.export_audit("inst-moreau-1", &key).unwrap();

    // An event rewritten: its hash no longer matches.
    let mut changed = lines.clone();
    changed[1]["decision"] = json!("allow");
    assert_eq!(
        verify_export(&ndjson(&changed), None),
        Err(ExportProblem::Chain(2))
    );

    // The last event removed, the checkpoint kept: the head no longer meets the chain.
    let mut cut = lines.clone();
    cut.remove(2);
    assert!(matches!(
        verify_export(&ndjson(&cut), None),
        Err(ExportProblem::Size {
            expected: 3,
            found: 2
        })
    ));

    // The first event removed: the chain no longer starts at 0.
    let mut headless = lines.clone();
    headless.remove(0);
    assert_eq!(
        verify_export(&ndjson(&headless), None),
        Err(ExportProblem::Chain(1))
    );

    // A checkpoint re-signed by another key: good on its own, not the instance's.
    let other = InstanceKey::from_bytes([7; 32]);
    let resigned = host.export_audit("inst-moreau-1", &other).unwrap();
    assert!(verify_export(&ndjson(&resigned), None).is_ok());
    assert_eq!(
        verify_export(&ndjson(&resigned), Some(&key.public())),
        Err(ExportProblem::Key)
    );

    // The checkpoint edited to claim fewer events.
    let mut forged = lines.clone();
    forged[3]["size"] = json!(2);
    forged.remove(2);
    assert_eq!(
        verify_export(&ndjson(&forged), None),
        Err(ExportProblem::Signature)
    );

    // No checkpoint at all.
    assert_eq!(
        verify_export(&ndjson(&lines[..3]), None),
        Err(ExportProblem::NoCheckpoint)
    );
}

#[test]
fn an_empty_log_exports_an_empty_head() {
    let (host, _) = Host::open(
        setup(Integrity::Official),
        &Storage::Memory,
        Arc::new(TicketBook::new()),
        None,
    )
    .unwrap();
    let key = InstanceKey::from_bytes(KEY);
    let lines = host.export_audit("local", &key).unwrap();
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0]["head"], Value::Null);
    assert_eq!(verify_export(&ndjson(&lines), None).unwrap().size, 0);
}

#[test]
fn a_store_changed_outside_the_host_is_seen_at_start() {
    let dir = tempfile::tempdir().unwrap();
    let storage = Storage::Folder(dir.path().to_path_buf());
    drop(host_with_three_events(&storage, Integrity::Official));
    let conn = rusqlite_open(&dir.path().join("host.sqlite"));
    conn.execute("DELETE FROM audit WHERE seq = 1", []).unwrap();
    drop(conn);

    let (host, events) = Host::open(
        setup(Integrity::Official),
        &storage,
        Arc::new(TicketBook::new()),
        None,
    )
    .unwrap();
    assert!(
        events
            .iter()
            .any(|e| matches!(e, HostEvent::AuditChainBroken { seq: 1 })),
        "{events:?}"
    );
    assert_eq!(host.integrity(), Integrity::Modified);

    // A development host only warns.
    let (host, _) = Host::open(
        setup(Integrity::Development),
        &storage,
        Arc::new(TicketBook::new()),
        None,
    )
    .unwrap();
    assert_eq!(host.integrity(), Integrity::Development);

    // The export of the folder still says so offline.
    let key = InstanceKey::from_bytes(KEY);
    let lines =
        sf_host::export_audit_folder(dir.path(), "local", "moreau.crm", &Clock::System, &key)
            .unwrap();
    assert_eq!(
        verify_export(&ndjson(&lines), None),
        Err(ExportProblem::Chain(2))
    );
}

fn rusqlite_open(path: &std::path::Path) -> rusqlite::Connection {
    rusqlite::Connection::open(path).unwrap()
}

#[test]
fn the_contract_fixture_is_really_signed() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/host-api-audit-checkpoint/valid/three-events.json"
    );
    let mut checkpoint: Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let signature = checkpoint
        .as_object_mut()
        .unwrap()
        .remove("signature")
        .unwrap();
    let public = checkpoint["key"]["public"].as_str().unwrap().to_owned();
    assert_eq!(public, InstanceKey::from_bytes(KEY).public());
    assert!(sf_host::verify_signature(
        &public,
        sf_core::host::canonical_json(&checkpoint).as_bytes(),
        signature.as_str().unwrap(),
    ));
}
