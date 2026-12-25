//! A signed approval needs passkeys, which a server has not yet: asking for one is refused there.
//! In development nobody signs.

#![cfg(test)]

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use sf_core::host::ResourceKind;
use sf_host::{Clock, Host, Integrity, People, Resource, Setup, Storage, TicketBook};

fn host(integrity: Integrity) -> Host {
    let setup = Setup {
        app_id: "lea.pay".into(),
        app_version: "0.1.0".into(),
        host_version: "test".into(),
        resources: vec![
            Resource::new(ResourceKind::Database, "main"),
            Resource::new(ResourceKind::Job, "spend"),
        ],
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        grants: vec!["jobs.background".into()],
        people: People::Local,
        integrity,
        clock: Clock::Fixed("2026-12-25T09:00:00Z".into()),
        network: Vec::new(),
        vault: None,
    };
    Host::open(setup, &Storage::Memory, Arc::new(TicketBook::new()), None)
        .unwrap()
        .0
}

fn batch(work: &Value) -> Value {
    json!({ "op": "database.batch", "resource": "main", "args": { "statements": [], "work": work } })
}

#[test]
fn a_server_without_passkeys_refuses_to_ask_for_a_signature() {
    for (integrity, refusal) in [
        (Integrity::Community, Some("permission_denied")),
        (Integrity::Development, None),
    ] {
        let host = host(integrity);
        let start = json!({ "start": [{ "id": "wf_1", "kind": "workflow", "name": "spend", "input": {} }] });
        host.call(&batch(&start), true).unwrap();
        let run = host.lease_runs().unwrap().remove(0);
        let ask = json!({
            "run": { "id": "wf_1", "attempt": run.attempt },
            "waits": [{ "step": "chief", "approval": {
                "title": "Buy a press", "to": [{ "person": "per_1" }], "sign": true,
            } }],
        });
        let refused = host.call(&batch(&ask), true).err();
        assert_eq!(
            refused.as_ref().map(|e| e.kind.as_str()),
            refusal,
            "{refused:?}"
        );
    }
}
