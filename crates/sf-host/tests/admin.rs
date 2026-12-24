//! The Administration ops (P2-14): only an app granted the system permission reaches the server,
//! with the ticket of a person, and every call is audited with what it acts on.
#![expect(
    clippy::unwrap_used,
    clippy::indexing_slicing,
    reason = "test helpers outside #[test] functions"
)]

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sf_core::host::{Actor, ErrorKind, HostError, OpResult};
use sf_host::{Admin, Clock, Host, Integrity, People, Setup, Storage, TicketBook};

fn setup(grants: &[&str]) -> Setup {
    Setup {
        app_id: "forgeron.admin".into(),
        app_version: "1.0.0".into(),
        host_version: "test".into(),
        resources: Vec::new(),
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        vault: None,
        grants: grants.iter().map(|g| (*g).to_owned()).collect(),
        people: People::Local,
        integrity: Integrity::Development,
        clock: Clock::System,
        network: Vec::new(),
    }
}

/// Remembers each call; refuses `admin.apps.approve` as a person without the right would be.
#[derive(Default)]
struct Recorder(Mutex<Vec<(String, Value, String)>>);

impl Admin for Recorder {
    fn call(&self, op: &str, args: &Value, by: &str) -> OpResult {
        self.0
            .lock()
            .unwrap()
            .push((op.to_owned(), args.clone(), by.to_owned()));
        if op == "admin.apps.approve" {
            return Err(HostError::new(
                ErrorKind::PermissionDenied,
                "You may not approve what apps ask for.",
            ));
        }
        Ok(json!({ "version": "1.1.0" }))
    }
}

fn host(grants: &[&str], admin: Option<Arc<Recorder>>) -> Host {
    let tickets = Arc::new(TicketBook::with([(
        "tkt_camille".to_owned(),
        Actor::User("camille".into()),
    )]));
    let (mut host, _) = Host::open(setup(grants), &Storage::Memory, tickets, None).unwrap();
    if let Some(admin) = admin {
        host.serve_admin(admin);
    }
    host
}

fn call(op: &str, args: Value, ticket: Option<&str>) -> Value {
    let mut call =
        json!({ "op": op, "resource": null, "args": args, "ctx": { "request_id": "req_1" } });
    if let Some(ticket) = ticket {
        call["ctx"]["ticket"] = json!(ticket);
    }
    call
}

#[test]
fn the_server_answers_as_the_person_of_the_ticket_and_the_call_is_audited_with_its_app() {
    let admin = Arc::new(Recorder::default());
    let host = host(&["system.apps.manage"], Some(Arc::clone(&admin)));
    let reply = host
        .call(
            &call(
                "admin.apps.rollback",
                json!({ "app": "forgeron.notes", "to": "1.0.0" }),
                Some("tkt_camille"),
            ),
            true,
        )
        .unwrap();
    assert_eq!(reply["version"], "1.1.0");
    let seen = admin.0.lock().unwrap();
    assert_eq!(seen[0].0, "admin.apps.rollback");
    assert_eq!(seen[0].2, "camille");
    let audit = host.audit().unwrap();
    let last = &audit.last().unwrap().0;
    assert_eq!(last["decision"], "allow");
    assert_eq!(last["resource"], "forgeron.notes");
    assert_eq!(last["permission"], "system.apps.manage");
    assert_eq!(last["actor"]["id"], "camille");
}

#[test]
fn an_app_without_the_system_permission_never_reaches_the_server() {
    let admin = Arc::new(Recorder::default());
    let host = host(&["directory.members.read"], Some(Arc::clone(&admin)));
    let error = host
        .call(
            &call("admin.members.list", json!({}), Some("tkt_camille")),
            true,
        )
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::PermissionDenied);
    assert_eq!(error.permission.as_deref(), Some("system.members.manage"));
    assert!(admin.0.lock().unwrap().is_empty());
}

#[test]
fn a_call_without_a_person_is_refused_and_audited() {
    let admin = Arc::new(Recorder::default());
    let host = host(&["system.members.manage"], Some(Arc::clone(&admin)));
    let error = host
        .call(&call("admin.members.list", json!({}), None), true)
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::PersonUnknown);
    assert!(admin.0.lock().unwrap().is_empty());
    assert_eq!(host.audit().unwrap().last().unwrap().0["decision"], "deny");
}

#[test]
fn a_refusal_of_the_server_is_audited_as_a_deny() {
    let admin = Arc::new(Recorder::default());
    let host = host(&["system.apps.manage"], Some(admin));
    let error = host
        .call(
            &call(
                "admin.apps.approve",
                json!({ "app": "forgeron.notes" }),
                Some("tkt_camille"),
            ),
            true,
        )
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::PermissionDenied);
    let audit = host.audit().unwrap();
    let last = &audit.last().unwrap().0;
    assert_eq!(last["decision"], "deny");
    assert_eq!(last["resource"], "forgeron.notes");
}

#[test]
fn without_an_organization_the_ops_are_unavailable() {
    let host = host(&["system.audit.read"], None);
    let error = host
        .call(
            &call("admin.audit.search", json!({}), Some("tkt_camille")),
            true,
        )
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Unavailable);
}

#[test]
fn arguments_follow_the_contract() {
    let host = host(
        &["system.members.manage"],
        Some(Arc::new(Recorder::default())),
    );
    let error = host
        .call(
            &call(
                "admin.teams.put",
                json!({ "id": "Sales!", "name": "Sales" }),
                Some("tkt_camille"),
            ),
            true,
        )
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::MalformedCall);
}
