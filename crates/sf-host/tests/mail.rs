//! The Local Runtime keeps the mails an app sends: in the store, as `.eml` files, and as events
//! the CLI prints.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::json;
use sf_core::host::{Actor, ResourceKind};
use sf_host::{
    Clock, Host, HostEvent, IncomingMail, Integrity, MailAddress, MailAnswer, MailAuth, MailNews,
    MailTrigger, People, Resource, Setup, Storage, TicketBook,
};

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

#[test]
fn a_mail_is_followed_by_its_id_and_no_address_of_a_member_is_told() {
    let (host, _) = Host::open(
        setup(&["email.send"]),
        &Storage::Memory,
        Arc::new(TicketBook::with([])),
        None,
    )
    .unwrap();
    let call = json!({ "op": "email.send", "resource": null, "args": {
        "id": "eml_q", "to": [{ "email": "Gone@exemple.fr" }, { "person": "local-developer" }],
        "subject": "s", "text": "t", "thread": "deal_1",
    } });
    assert_eq!(host.call(&call, true).unwrap()["message_id"], "eml_q");
    let news = |status, email: Option<&str>, reason: &str| MailNews {
        status,
        email: email.map(str::to_owned),
        reason: Some(reason.to_owned()),
    };
    let refused = "550 <local-developer@people.localhost> unknown";
    assert_eq!(host.mail_news("eml_q", &news("sent", None, "")).unwrap(), 2);
    let one = news("bounced", Some("Local-Developer@people.localhost"), refused);
    assert_eq!(host.mail_news("eml_q", &one).unwrap(), 1);
    // What comes late takes nothing back.
    assert_eq!(host.mail_news("eml_q", &news("sent", None, "")).unwrap(), 0);
    let get = json!({ "op": "email.get", "resource": null, "args": { "id": "eml_q" } });
    let mail = &host.call(&get, true).unwrap()["mail"];
    assert_eq!(mail["status"], "bounced");
    assert_eq!(mail["thread"], "deal_1");
    assert_eq!(mail["recipients"][0]["email"], "gone@exemple.fr");
    assert_eq!(mail["recipients"][0]["status"], "sent");
    assert_eq!(mail["recipients"][1]["person"], "local-developer");
    assert_eq!(
        mail["recipients"][1]["reason"],
        "550 <their address> unknown"
    );
}

#[test]
fn a_mail_that_comes_back_starts_the_triggers_of_its_tag_once() {
    let mut setup = setup(&["email.send"]);
    setup.resources = vec![Resource::new(ResourceKind::Database, "main")];
    let (mut host, _) = Host::open(
        setup,
        &Storage::Memory,
        Arc::new(TicketBook::with([])),
        None,
    )
    .unwrap();
    let trigger = |tag: &str| MailTrigger {
        on: "status".to_owned(),
        status: vec!["bounced".into()],
        tag: Some(tag.into()),
        ..MailTrigger::default()
    };
    host.follow_mails(
        [
            ("mine".into(), trigger("invoice")),
            ("not".into(), trigger("other")),
        ]
        .into(),
    );
    let call = json!({ "op": "email.send", "resource": null, "args": {
        "id": "eml_q", "to": [{ "email": "gone@exemple.fr" }], "subject": "s", "text": "t",
        "tag": "invoice", "thread": "inv_1",
    } });
    host.call(&call, true).unwrap();
    let back = MailNews {
        status: "bounced",
        email: None,
        reason: Some("550 5.1.1 unknown".into()),
    };
    host.mail_news("eml_q", &back).unwrap();
    host.mail_news("eml_q", &back).unwrap();
    let runs = host.lease_runs().unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(
        (runs[0].kind.as_str(), runs[0].name.as_str()),
        ("mail", "mine")
    );
    assert_eq!(runs[0].input["thread"], "inv_1");
    assert_eq!(runs[0].input["recipient"]["email"], "gone@exemple.fr");
    assert_eq!(runs[0].input["status"], "bounced");
}

#[test]
fn an_app_receives_mails_and_answers_in_the_conversation() {
    let mut setup = setup(&["email.send", "email.receive"]);
    setup.resources = vec![
        Resource::new(ResourceKind::Database, "main"),
        Resource::new(ResourceKind::Blob, "main"),
        Resource::new(ResourceKind::Job, "ticket"),
    ];
    let tickets = Arc::new(TicketBook::with([("tkt_job".to_owned(), Actor::None)]));
    let (mut host, _) = Host::open(setup, &Storage::Memory, tickets, None).unwrap();
    let raw = |from: &str, id: &str, more: &str| {
        format!(
            "From: {from}\r\nTo: support\r\nSubject: Panne\r\nMessage-ID: <{id}@client.fr>\r\n{more}Content-Type: multipart/mixed; boundary=m\r\n\r\n--m\r\n\r\nPlus d'encre\r\n\r\nOn Monday, Support wrote:\r\n> Bonjour\r\n--m\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=\"a.txt\"\r\n\r\nhi\r\n--m--\r\n"
        )
    };
    let arriving = |raw: &str, to: &str, dmarc: &str| {
        let said = || dmarc.to_owned();
        let auth = MailAuth {
            spf: said(),
            dkim: said(),
            dmarc: said(),
        };
        let local = to.split('@').next().unwrap();
        IncomingMail::read(raw.as_bytes(), MailAddress::read(local), auth).unwrap()
    };
    let first = raw("Ada@People.localhost", "1", "");
    let refused = |answer: MailAnswer| match answer {
        MailAnswer::Refused { later, reason } => (later, reason),
        MailAnswer::Accepted => panic!("accepted"),
    };
    let trigger = MailTrigger {
        on: "received".into(),
        address: "support".into(),
        from: "members".into(),
        ..MailTrigger::default()
    };
    host.follow_mails(BTreeMap::from([("ticket".to_owned(), trigger)]));
    let mail = arriving(&first, "support+paris.crm@x", "pass");
    assert_eq!(
        refused(host.receive_mail(&mail).unwrap()),
        (false, "There is no such address.".to_owned())
    );
    host.serve_mailboxes(Arc::new(|name| format!("{name}.crm@apps.localhost")));

    // Taken once, whatever the number of times it is sent.
    let mail = arriving(&first, "support.crm+paris@x", "pass");
    assert_eq!(host.receive_mail(&mail).unwrap(), MailAnswer::Accepted);
    assert_eq!(host.receive_mail(&mail).unwrap(), MailAnswer::Accepted);
    let runs = host.lease_runs().unwrap();
    assert_eq!(runs.len(), 1);
    let input = &runs[0].input;
    assert_eq!(input["person"], "ada");
    assert_eq!(input["tag"], "paris");
    assert_eq!(input["reply"], "Plus d'encre");
    assert_eq!(input["attachments"][0]["filename"], "a.txt");
    let key = input["attachments"][0]["key"].as_str().unwrap();
    let call = |op: &str, resource: Option<&str>, args: serde_json::Value| {
        let resource = resource.map(|name| json!({ "kind": "blob", "name": name }));
        host.call(
            &json!({ "op": op, "resource": resource, "args": args, "ctx": { "request_id": "req_1", "ticket": "tkt_job" } }),
            true,
        )
    };

    // Nobody else writes first, and what nobody wrote is dropped.
    let stranger = arriving(&raw("x@y.z", "2", ""), "support.crm@x", "pass");
    assert!(!refused(host.receive_mail(&stranger).unwrap()).0);
    let unproven = arriving(
        &raw("ada@people.localhost", "3", ""),
        "support.crm@x",
        "fail",
    );
    assert!(!refused(host.receive_mail(&unproven).unwrap()).0);
    let away = raw(
        "ada@people.localhost",
        "4",
        "Auto-Submitted: auto-replied\r\n",
    );
    let away = arriving(&away, "support.crm@x", "pass");
    assert_eq!(host.receive_mail(&away).unwrap(), MailAnswer::Accepted);
    assert!(host.lease_runs().unwrap().is_empty());

    // The answer goes on with the conversation; who receives it answers to the thread.
    let sent = json!({
        "to": [{ "email": "x@y.z" }], "subject": "Re: Panne", "text": "On vient.",
        "from": "support", "in_reply_to": input["id"], "thread": "tck_1",
    });
    for _ in 0..20 {
        call("email.send", None, sent.clone()).unwrap();
    }
    let robot = call("email.send", None, sent).unwrap_err();
    assert_eq!(robot.kind.as_str(), "rate_limited");
    assert!(robot.retry_after.is_some());
    let mail = host.outbox().unwrap().remove(0);
    assert_eq!(mail["from"]["email"], "support.crm@apps.localhost");
    let to = mail["reply_to"]["email"].as_str().unwrap();
    assert!(to.starts_with("r-"), "{to}");
    let args = json!({ "to": "support", "thread": "tck_1" });
    assert_eq!(call("email.address", None, args).unwrap()["address"], to);
    let answer = arriving(&raw("x@y.z", "5", ""), to, "none");
    assert_eq!(host.receive_mail(&answer).unwrap(), MailAnswer::Accepted);
    let runs = host.lease_runs().unwrap();
    assert_eq!(runs[0].input["thread"], "tck_1");
    assert_eq!(runs[0].input["address"], "support");
    assert_eq!(runs[0].input["verified"], false);
    assert!(key.starts_with("mail/rcv_"), "{key}");
}
