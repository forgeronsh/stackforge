//! Bridges v1: an app calls an operation it consumes only with `bridges.consume`, a person's
//! ticket and an operation its manifest declares; the provider is checked against the consumed
//! hash, and every call is audited under the name of the operation.
#![expect(
    clippy::unwrap_used,
    clippy::indexing_slicing,
    reason = "test helpers outside #[test] functions"
)]

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sf_core::host::{Actor, ErrorKind, OpResult};
use sf_host::{
    BridgeRequest, Bridges, Clock, Consumed, Host, Integrity, People, Setup, Storage, TicketBook,
};

const HASH: &str = "sha256:aaaa";

fn setup(grants: &[&str]) -> Setup {
    Setup {
        app_id: "forgeron.notes".into(),
        app_version: "1.0.0".into(),
        host_version: "test".into(),
        resources: Vec::new(),
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        grants: grants.iter().map(|g| (*g).to_owned()).collect(),
        people: People::Local,
        integrity: Integrity::Development,
        clock: Clock::System,
        network: Vec::new(),
        vault: None,
    }
}

/// A provider that publishes `file-issue` with `provides`, and remembers who called.
struct Tasks {
    provides: Option<Value>,
    seen: Mutex<Vec<(String, Value, String)>>,
}

impl Bridges for Tasks {
    fn call(&self, request: &BridgeRequest<'_>) -> OpResult {
        let action = request.consumed.resolve(self.provides.as_ref())?;
        self.seen
            .lock()
            .unwrap()
            .push((action, request.input.clone(), request.person.to_owned()));
        Ok(json!({ "output": { "key": "OPS-143" } }))
    }
}

fn tasks(hash: &str) -> Arc<Tasks> {
    Arc::new(Tasks {
        provides: Some(json!({
            "file-issue": { "action": "issues.file", "version": "1.0.0", "hash": hash }
        })),
        seen: Mutex::new(Vec::new()),
    })
}

fn host(grants: &[&str], provider: Arc<Tasks>) -> Host {
    let tickets = Arc::new(TicketBook::with([(
        "tkt_ada".to_owned(),
        Actor::User("ada".into()),
    )]));
    let (mut host, _) = Host::open(setup(grants), &Storage::Memory, tickets, None).unwrap();
    let consumes = BTreeMap::from([(
        "file-issue".to_owned(),
        Consumed {
            app: "forgeron.tasks".into(),
            operation: "file-issue".into(),
            major: 1,
            hash: HASH.into(),
        },
    )]);
    host.serve_bridges(consumes, provider);
    host
}

fn call(name: &str, ticket: Option<&str>) -> Value {
    let mut call = json!({
        "op": "bridge.call",
        "resource": name,
        "args": { "input": { "team": "OPS", "title": "Order boxes" } },
        "ctx": { "request_id": "req_1" },
    });
    if let Some(ticket) = ticket {
        call["ctx"]["ticket"] = json!(ticket);
    }
    call
}

#[test]
fn the_provider_runs_as_the_person_and_the_call_is_audited() {
    let provider = tasks(HASH);
    let host = host(&["bridges.consume"], Arc::clone(&provider));
    let reply = host
        .call(&call("file-issue", Some("tkt_ada")), true)
        .unwrap();
    assert_eq!(reply["output"]["key"], "OPS-143");
    let seen = provider.seen.lock().unwrap();
    assert_eq!(seen[0].0, "issues.file");
    assert_eq!(seen[0].1["title"], "Order boxes");
    assert_eq!(seen[0].2, "ada");
    let audit = host.audit().unwrap();
    let last = &audit.last().unwrap().0;
    assert_eq!(last["op"], "bridge.call");
    assert_eq!(last["resource"], "file-issue");
    assert_eq!(last["decision"], "allow");
    assert_eq!(last["permission"], "bridges.consume");
}

#[test]
fn a_changed_contract_is_refused_and_audited() {
    let host = host(&["bridges.consume"], tasks("sha256:bbbb"));
    let error = host
        .call(&call("file-issue", Some("tkt_ada")), true)
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::PreconditionFailed);
    assert!(error.message.contains("SF2008"), "{}", error.message);
    let audit = host.audit().unwrap();
    assert_eq!(audit.last().unwrap().0["decision"], "deny");
}

#[test]
fn an_absent_provider_is_unavailable() {
    let provider = Arc::new(Tasks {
        provides: None,
        seen: Mutex::new(Vec::new()),
    });
    let host = host(&["bridges.consume"], provider);
    let error = host
        .call(&call("file-issue", Some("tkt_ada")), true)
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Unavailable);
}

#[test]
fn the_permission_a_person_and_a_declared_operation_are_needed() {
    let host_without = host(&[], tasks(HASH));
    let error = host_without
        .call(&call("file-issue", Some("tkt_ada")), true)
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::PermissionDenied);
    assert_eq!(error.permission.as_deref(), Some("bridges.consume"));

    let host = host(&["bridges.consume"], tasks(HASH));
    let error = host.call(&call("file-issue", None), true).unwrap_err();
    assert_eq!(error.kind, ErrorKind::PersonUnknown);
    let error = host
        .call(&call("other", Some("tkt_ada")), true)
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::ResourceNotDeclared);
    assert_eq!(error.permission.as_deref(), Some("bridge:other"));
}
