//! How the guests of an app come in: the codes, the sessions, and what a restore ends. The ops
//! `guests.*` are in the conformance guarantees.

#![cfg(test)]

use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::json;
use sf_host::{
    Clock, GuestEntry, GuestMail, Host, Integrity, People, Setup, Storage, TicketBook,
    erase_guests_since, sign_guests_out,
};

#[derive(Default)]
struct Sent(Mutex<Vec<(String, String)>>);

impl GuestMail for Sent {
    fn origin(&self) -> String {
        "https://shop-public.moreau.test".to_owned()
    }
    fn send(&self, to: &str, subject: &str, text: &str, _ttl: i64) {
        let mail = (to.to_owned(), format!("{subject}\n{text}"));
        self.0.lock().unwrap().push(mail);
    }
}

impl Sent {
    fn count(&self) -> usize {
        self.0.lock().unwrap().len()
    }
    /// The code of the last mail: how its subject starts.
    fn code(&self) -> String {
        let sent = self.0.lock().unwrap();
        sent.last().unwrap().1.chars().take(6).collect()
    }
}

fn host(folder: &Path, now: &str, open: bool, sent: &Arc<Sent>) -> Host {
    let setup = Setup {
        app_id: "moreau.shop".to_owned(),
        app_version: "1.0.0".to_owned(),
        host_version: "0.0.0".to_owned(),
        resources: Vec::new(),
        agreements: Vec::new(),
        secrets: std::iter::empty().collect(),
        vault: None,
        grants: vec!["guests.sign-in".to_owned()],
        people: People::Listed(sf_host::Directory::default()),
        integrity: Integrity::Development,
        clock: Clock::Fixed(now.to_owned()),
        network: Vec::new(),
    };
    let storage = Storage::Folder(folder.to_path_buf());
    let tickets = Arc::new(TicketBook::new());
    let (mut host, _) = Host::open(setup, &storage, tickets, None).unwrap();
    host.serve_guests(GuestEntry {
        app: "Shop".to_owned(),
        open,
        targets: Vec::new(),
        mail: Arc::clone(sent) as Arc<dyn GuestMail>,
    });
    host
}

fn invite(host: &Host, email: &str) {
    let call = json!({ "op": "guests.invite", "resource": null, "args": { "email": email, "path": "/account" }, "ctx": { "request_id": "req_1" } });
    host.call(&call, true).unwrap();
}

const NINE: &str = "2026-12-17T09:00:00Z";

#[test]
fn a_guest_comes_in_with_the_code_sent_to_them() {
    let folder = tempfile::tempdir().unwrap();
    let sent = Arc::new(Sent::default());
    let shop = host(folder.path(), NINE, false, &sent);
    // Nobody was invited there: no mail, and nothing tells it.
    shop.guest_code("bob@example.com", "v_1").unwrap();
    assert_eq!(sent.count(), 0);

    invite(&shop, "bob@example.com");
    let url = "https://shop-public.moreau.test/account";
    assert!(sent.0.lock().unwrap()[0].1.contains(url));

    shop.guest_code(" Bob@Example.com ", "v_1").unwrap();
    let code = sent.code();
    let wrong = if code == "000000" { "000001" } else { "000000" };
    assert_eq!(shop.sign_in_guest("bob@example.com", wrong).unwrap(), None);
    let opened = shop.sign_in_guest("bob@example.com", &code).unwrap();
    let token = opened.unwrap().token;
    let known = shop.known_guest(&token).unwrap().unwrap();
    assert!(known.starts_with("gst_"));
    // A code works once.
    assert_eq!(shop.sign_in_guest("bob@example.com", &code).unwrap(), None);

    shop.sign_out_guest(&token).unwrap();
    assert_eq!(shop.known_guest(&token).unwrap(), None);
}

#[test]
fn a_code_ends_after_five_tries_or_ten_minutes() {
    let folder = tempfile::tempdir().unwrap();
    let sent = Arc::new(Sent::default());
    let shop = host(folder.path(), NINE, true, &sent);
    shop.guest_code("bob@example.com", "v_1").unwrap();
    for _ in 0..5 {
        assert_eq!(shop.sign_in_guest("bob@example.com", "x").unwrap(), None);
    }
    let guessed = shop.sign_in_guest("bob@example.com", &sent.code()).unwrap();
    assert_eq!(guessed, None);

    shop.guest_code("bob@example.com", "v_1").unwrap();
    let later = host(folder.path(), "2026-12-17T09:10:00Z", true, &sent);
    let late = later.sign_in_guest("bob@example.com", &sent.code());
    assert_eq!(late.unwrap(), None);
}

#[test]
fn an_address_gets_five_codes_an_hour_and_a_visitor_asks_for_twenty() {
    let folder = tempfile::tempdir().unwrap();
    let sent = Arc::new(Sent::default());
    let shop = host(folder.path(), NINE, true, &sent);
    for _ in 0..7 {
        shop.guest_code("bob@example.com", "v_1").unwrap();
    }
    assert_eq!(sent.count(), 5);
    for n in 0..20 {
        let address = format!("guest{n}@example.com");
        shop.guest_code(&address, "v_1").unwrap();
    }
    assert_eq!(sent.count(), 5 + 13);
}

#[test]
fn a_session_ends_after_thirty_days_with_the_guest_or_with_a_restore() {
    let folder = tempfile::tempdir().unwrap();
    let sent = Arc::new(Sent::default());
    let shop = host(folder.path(), NINE, true, &sent);
    let sign_in = || {
        shop.guest_code("bob@example.com", "v_1").unwrap();
        let opened = shop.sign_in_guest("bob@example.com", &sent.code());
        opened.unwrap().unwrap().token
    };
    let token = sign_in();
    let after = host(folder.path(), "2027-01-16T09:00:00Z", true, &sent);
    assert_eq!(after.known_guest(&token).unwrap(), None);

    let id = shop.known_guest(&token).unwrap().unwrap();
    let call = json!({ "op": "guests.remove", "resource": null, "args": { "id": id }, "ctx": { "request_id": "req_1" } });
    assert_eq!(shop.call(&call, true).unwrap(), json!({ "removed": true }));
    assert_eq!(shop.known_guest(&token).unwrap(), None);

    let token = sign_in();
    sign_guests_out(&folder.path().join("host.sqlite")).unwrap();
    assert_eq!(shop.known_guest(&token).unwrap(), None);
}

#[test]
fn a_guest_removed_does_not_come_back_with_an_older_copy() {
    let folder = tempfile::tempdir().unwrap();
    let sent = Arc::new(Sent::default());
    let shop = host(folder.path(), NINE, false, &sent);
    invite(&shop, "bob@example.com");
    invite(&shop, "eve@example.com");
    let [live, copy] = ["host.sqlite", "older.sqlite"].map(|name| folder.path().join(name));
    let guests = |path: &std::path::Path| -> Vec<(String, String)> {
        let conn = rusqlite::Connection::open(path).unwrap();
        let mut all = conn
            .prepare("SELECT id, email FROM guest ORDER BY email")
            .unwrap();
        let rows = all.query_map([], |row| Ok((row.get(0)?, row.get(1)?)));
        rows.unwrap().map(Result::unwrap).collect()
    };
    rusqlite::Connection::open(&live)
        .unwrap()
        .execute("VACUUM INTO ?1", [copy.to_str().unwrap()])
        .unwrap();
    let bob = guests(&live)[0].0.clone();
    let call = json!({ "op": "guests.remove", "resource": null, "args": { "id": bob }, "ctx": { "request_id": "req_1" } });
    shop.call(&call, true).unwrap();
    assert_eq!(guests(&copy).len(), 2);
    erase_guests_since(&live, &copy).unwrap();
    assert_eq!(guests(&copy).len(), 1);
    assert_eq!(guests(&copy)[0].1, "eve@example.com");
    // Nothing of the address is left, in the counts of the hour nor in the free pages.
    drop(shop);
    let kept = rusqlite::Connection::open(&live).unwrap();
    kept.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    let bytes = std::fs::read(&live).unwrap();
    assert!(!bytes.windows(7).any(|w| w == b"bob@exa"));
}
