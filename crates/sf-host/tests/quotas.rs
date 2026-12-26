//! What a self-hosted app may use, once an admin set a limit: refused past it with the wait, told
//! to the admins before that, and never for the apps they act with.

#![cfg(test)]

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use sf_core::host::{ErrorKind, HostError};
use sf_host::{
    Clock, Directory, Host, Inbox, Integrity, MailChoice, Notification, People, Person, Setup,
    Storage, TicketBook,
};

#[derive(Default)]
struct Told(Mutex<Vec<Notification>>);

impl Inbox for Told {
    fn deliver(&self, notification: &Notification) -> Result<String, HostError> {
        self.0.lock().unwrap().push(notification.clone());
        Ok("ntf_1".into())
    }

    fn notice(&self, _: &str, _: &str, _: Option<&str>) -> Result<(MailChoice, bool), HostError> {
        Ok((MailChoice::Wait, false))
    }
}

fn host(app: &str) -> (Host, Arc<Told>) {
    let person = |teams: &[&str]| Person {
        teams: teams.iter().map(|t| (*t).to_owned()).collect(),
        ..Person::member("someone@moreau.fr", None)
    };
    let setup = Setup {
        app_id: app.into(),
        app_version: "1.0.0".into(),
        host_version: "test".into(),
        resources: Vec::new(),
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        vault: None,
        grants: Vec::new(),
        people: People::Listed(Directory {
            people: BTreeMap::from([
                ("camille".to_owned(), person(&["admin"])),
                ("jules".to_owned(), person(&[])),
            ]),
            teams: BTreeMap::new(),
        }),
        integrity: Integrity::Development,
        clock: Clock::System,
        network: Vec::new(),
    };
    let tickets = Arc::new(TicketBook::with([]));
    let (mut host, _) = Host::open(setup, &Storage::Memory, tickets, None).unwrap();
    let told = Arc::new(Told::default());
    host.serve_inbox(Arc::clone(&told) as Arc<dyn Inbox>);
    (host, told)
}

#[test]
fn an_app_has_no_limit_until_an_admin_sets_one() {
    let (host, told) = host("moreau.crm");
    for _ in 0..50 {
        host.take_request(Some("jules")).unwrap();
    }
    assert_eq!(host.jobs_left(100), 100);
    assert!(told.0.lock().unwrap().is_empty());
}

#[test]
fn the_admins_hear_of_it_once_before_a_person_is_refused() {
    let (host, told) = host("moreau.crm");
    host.set_quota("requests_per_person", Some(5)).unwrap();
    for _ in 0..5 {
        host.take_request(Some("jules")).unwrap();
    }
    let refused = host.take_request(Some("jules")).unwrap_err();
    assert_eq!(refused.kind, ErrorKind::RateLimited);
    assert!((1..=61).contains(&refused.retry_after.unwrap()));
    host.take_request(Some("camille")).unwrap();

    let told = told.0.lock().unwrap();
    assert_eq!(told.len(), 1, "one admin, one notification");
    assert_eq!(told[0].person, "camille");
    assert_eq!(told[0].tag.as_deref(), Some("quota.requests_per_person"));
}

#[test]
fn jobs_wait_for_their_turn() {
    let (host, _) = host("moreau.crm");
    host.set_quota("jobs", Some(3)).unwrap();
    assert_eq!(host.jobs_left(100), 3);
    host.jobs_handed(2);
    assert_eq!(host.jobs_left(100), 1);
    host.jobs_handed(1);
    assert_eq!(host.jobs_left(100), 0);
}

#[test]
fn administration_is_never_limited() {
    let (host, _) = host("forgeron.admin");
    host.set_quota("requests", Some(1)).unwrap();
    for _ in 0..5 {
        host.take_request(Some("camille")).unwrap();
    }
}
