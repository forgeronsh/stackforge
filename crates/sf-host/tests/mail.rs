//! The Local Runtime keeps the mails an app sends: in the store, as `.eml` files, and as events
//! the CLI prints.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::json;
use sf_core::host::Actor;
use sf_host::{Clock, Host, HostEvent, Integrity, People, Setup, Storage, TicketBook};

fn setup(grants: &[&str]) -> Setup {
    Setup {
        app_id: "moreau.crm".into(),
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

#[test]
fn a_dev_host_keeps_each_mail_as_an_eml_file_and_tells_the_cli() {
    let dir = std::env::temp_dir().join(format!("sf-host-mail-{}", std::process::id()));
    let _clean = std::fs::remove_dir_all(&dir);
    let tickets = Arc::new(TicketBook::with([(
        "tkt_dev".to_owned(),
        Actor::User("local-developer".into()),
    )]));
    let (mut host, _) = Host::open(
        setup(&["email.send"]),
        &Storage::Folder(dir.clone()),
        tickets,
        None,
    )
    .unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&seen);
    host.on_event(move |event| {
        if let HostEvent::Mail(mail) = event {
            sink.lock().unwrap().push(*mail);
        }
    });
    let call = json!({
        "op": "email.send",
        "resource": null,
        "args": { "to": [{ "person": "local-developer" }], "subject": "Invitation", "text": "Join the workspace." },
        "ctx": { "request_id": "req_1", "ticket": "tkt_dev" },
    });
    let reply = host.call(&call, true).unwrap();
    assert_eq!(reply["status"], "captured");
    assert_eq!(reply["deduplicated"], false);

    let seen = seen.lock().unwrap();
    let mail = seen.first().expect("a mail event");
    assert_eq!(mail.to[0].email, "local-developer@people.localhost");
    let path = mail.path.clone().expect("an .eml file");
    let eml = std::fs::read_to_string(&path).unwrap();
    assert!(eml.contains("Subject: Invitation\r\n"), "{eml}");
    assert_eq!(host.outbox().unwrap().len(), 1);
    assert_eq!(host.outbox().unwrap()[0]["actor"]["id"], "local-developer");
    let _clean = std::fs::remove_dir_all(&dir);
}

#[test]
fn without_the_grant_nothing_is_kept_and_the_refusal_is_audited() {
    let (host, _) = Host::open(
        setup(&[]),
        &Storage::Memory,
        Arc::new(TicketBook::with([])),
        None,
    )
    .unwrap();
    let call = json!({ "op": "email.send", "resource": null, "args": { "to": [{ "email": "a@exemple.fr" }], "subject": "s", "text": "t" } });
    let error = host.call(&call, true).unwrap_err();
    assert_eq!(error.kind.code(), "SF4005");
    assert_eq!(error.permission.as_deref(), Some("email.send"));
    assert!(host.outbox().unwrap().is_empty());
    let audit = host.audit().unwrap();
    assert_eq!(audit[0].0["permission"], "email.send");
    assert_eq!(audit[0].0["decision"], "deny");
}
