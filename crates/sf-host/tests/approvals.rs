//! The approvals of a server: who is told, and that none is asked to sign, for lack of passkeys.

#![cfg(test)]

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sf_core::host::{HostError, ResourceKind};
use sf_host::{
    Clock, Directory, Host, Inbox, Integrity, MailChoice, Notification, People, Person, Resource,
    Setup, Storage, TicketBook,
};

fn host(integrity: Integrity, people: People) -> Host {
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
        people,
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
        let host = host(integrity, People::Local);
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

#[derive(Default)]
struct Inboxes(Mutex<Vec<(String, String)>>);

impl Inbox for Inboxes {
    fn deliver(&self, n: &Notification) -> Result<String, HostError> {
        self.0
            .lock()
            .unwrap()
            .push((n.person.clone(), n.title.clone()));
        Ok("1".into())
    }

    fn notice(&self, _: &str, _: &str, _: Option<&str>) -> Result<(MailChoice, bool), HostError> {
        Ok((MailChoice::Wait, false))
    }
}

#[test]
fn those_asked_find_it_in_their_inbox_but_not_who_started_it() {
    let inboxes = Arc::new(Inboxes::default());
    let person = |id: &str, teams: &[&str]| {
        let mut person = Person::member(format!("{id}@acme.test"), None);
        person.teams = teams.iter().map(|t| (*t).to_owned()).collect();
        (id.to_owned(), person)
    };
    let people = People::Listed(Directory {
        people: [
            person("per_ada", &["chiefs"]),
            person("per_bob", &["chiefs"]),
            person("per_cy", &[]),
        ]
        .into(),
        ..Directory::default()
    });
    let mut host = host(Integrity::Community, people);
    host.serve_inbox(Arc::<Inboxes>::clone(&inboxes));
    let started =
        json!({ "kind": "user", "id": "per_ada", "levels": [], "name": null, "teams": ["chiefs"] });
    let start = json!({ "start": [{ "id": "wf_1", "kind": "workflow", "name": "spend", "input": {}, "person": started }] });
    host.call(&batch(&start), true).unwrap();
    let run = host.lease_runs().unwrap().remove(0);
    let ask = json!({
        "run": { "id": "wf_1", "attempt": run.attempt },
        "waits": [{ "step": "chief", "approval": { "title": "Buy a press", "to": [{ "team": "chiefs" }] } }],
    });
    host.call(&batch(&ask), true).unwrap();
    assert_eq!(
        *inboxes.0.lock().unwrap(),
        [("per_bob".to_owned(), "Buy a press".to_owned())]
    );
}
