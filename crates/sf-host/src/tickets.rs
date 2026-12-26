//! Tickets: the front door issues one for each request, job or delivery, and the host reads the
//! actor from it. The app copies it into its calls but never learns who it names.
//!
//! [`SignedTickets`] is the format of C9 (`sft1.<claims>.<mac>`, the same bytes as `ticket.ts`):
//! short-lived, bound to one host and one app, checked with no state but the key drawn at start.
//! [`TicketBook`] keeps random tickets in memory, for the recordings of `fixtures/host-api`.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError, RwLock};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use hmac::{Hmac, KeyInit as _, Mac as _};
use sf_contract::ticket_claims::{TicketClaims, TicketClaimsActor};
use sf_core::host::{Actor, TicketIssuer, Tickets};
use sha2::Sha256;

use crate::{Clock, proof};

/// Tickets in memory, issued and revoked by the front door.
#[derive(Debug, Default)]
pub struct TicketBook {
    tickets: Mutex<HashMap<String, (Actor, u32)>>,
}

impl TicketBook {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// A book that knows these tickets only (the recordings).
    #[must_use]
    pub fn with(tickets: impl IntoIterator<Item = (String, Actor)>) -> Self {
        Self::with_hops(tickets.into_iter().map(|(t, actor)| (t, actor, 0)))
    }

    /// As [`TicketBook::with`], each with how many apps led each other to its work.
    #[must_use]
    pub fn with_hops(tickets: impl IntoIterator<Item = (String, Actor, u32)>) -> Self {
        let tickets = tickets
            .into_iter()
            .map(|(t, actor, hops)| (t, (actor, hops)));
        Self {
            tickets: Mutex::new(tickets.collect()),
        }
    }

    /// Issues a new ticket for `actor`: 32 random bytes, hex.
    ///
    /// # Errors
    /// When the system has no randomness to give.
    pub fn issue(&self, actor: Actor) -> Result<String, getrandom::Error> {
        self.issue_after(actor, 0)
    }

    /// Issues a new ticket for work that `hops` apps led each other to.
    ///
    /// # Errors
    /// When the system has no randomness to give.
    pub fn issue_after(&self, actor: Actor, hops: u32) -> Result<String, getrandom::Error> {
        let mut bytes = [0_u8; 32];
        getrandom::fill(&mut bytes)?;
        let ticket: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let ticket = format!("tkt_{ticket}");
        self.map().insert(ticket.clone(), (actor, hops));
        Ok(ticket)
    }

    /// Forgets a ticket: the calls of a finished request are refused.
    pub fn revoke(&self, ticket: &str) {
        self.map().remove(ticket);
    }

    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, (Actor, u32)>> {
        self.tickets.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Tickets for TicketBook {
    fn resolve(&self, ticket: &str) -> Option<Actor> {
        self.map().get(ticket).map(|(actor, _)| actor.clone())
    }

    fn hops(&self, ticket: &str) -> u32 {
        self.map().get(ticket).map_or(0, |(_, hops)| *hops)
    }
}

impl TicketIssuer for TicketBook {
    fn issue_after(&self, actor: Actor, hops: u32) -> Option<String> {
        Self::issue_after(self, actor, hops).ok()
    }

    fn revoke(&self, ticket: &str) {
        Self::revoke(self, ticket);
    }
}

const PREFIX: &str = "sft1";
/// A request ticket lives 15 minutes (`TICKET_MAX_SECONDS.user`).
pub const USER_TICKET_SECONDS: i64 = 15 * 60;
/// A job's ticket lives as long as its run, at most a day (`TICKET_MAX_SECONDS.job`).
pub const JOB_TICKET_SECONDS: i64 = 24 * 60 * 60;
/// How far in the future `iat` may be, for clocks a little apart.
const SKEW_SECONDS: i64 = 30;

/// Why a ticket was refused (`TicketProblem` of `ticket.ts`). The host answers `ticket_invalid`
/// whatever the problem; the detail is for the logs (SF6015).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TicketProblem {
    Malformed,
    BadMac,
    Expired,
    NotYetValid,
    WrongApp,
    /// Issued by another host: a ticket never crosses servers.
    WrongHost,
    /// Given back at the end of its request: its calls are over.
    Revoked,
}

/// Why a ticket could not be issued.
#[derive(Debug, thiserror::Error)]
pub enum IssueError {
    #[error("the system has no randomness to give: {0}")]
    Random(#[from] getrandom::Error),
    #[error("the ticket claims break the contract: {0}")]
    Claims(String),
}

/// The `sft1` tickets of one app on one host.
pub struct SignedTickets {
    /// HMAC-SHA256 keyed once: each ticket clones it.
    mac: Hmac<Sha256>,
    host: String,
    app: RwLock<String>,
    clock: Clock,
    /// Tickets given back before they expire, with their `exp`, forgotten once past it.
    revoked: Mutex<HashMap<String, i64>>,
    /// Tickets of requests still being answered, with the later `exp` they were given.
    extended: Mutex<HashMap<String, i64>>,
    /// How hard the proof of work of a visitor is, and the proofs already given.
    proof_max: u32,
    proofs: Mutex<proof::Used>,
}

impl std::fmt::Debug for SignedTickets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SignedTickets")
            .field("host", &self.host)
            .field("app", &self.app())
            .finish_non_exhaustive()
    }
}

impl SignedTickets {
    /// Tickets under a key of 32 random bytes, drawn now and never written anywhere.
    ///
    /// # Errors
    /// When the system has no randomness to give.
    pub fn new(
        host: impl Into<String>,
        app: impl Into<String>,
        clock: Clock,
    ) -> Result<Self, getrandom::Error> {
        let mut key = [0_u8; 32];
        getrandom::fill(&mut key)?;
        Ok(Self::with_key(key, host, app, clock))
    }

    /// Tickets under a known key: the tests and the vectors shared with `ticket.ts`.
    #[must_use]
    pub fn with_key(
        key: [u8; 32],
        host: impl Into<String>,
        app: impl Into<String>,
        clock: Clock,
    ) -> Self {
        // HMAC pads a short key with zeros to its block: keyed with the padded block, it gives the
        // same MAC as with the 32 bytes, by a constructor that cannot fail.
        let block: [u8; 64] = std::array::from_fn(|i| key.get(i).copied().unwrap_or_default());
        Self {
            mac: <Hmac<Sha256>>::new(&block.into()),
            host: host.into(),
            app: RwLock::new(app.into()),
            clock,
            revoked: Mutex::new(HashMap::new()),
            extended: Mutex::new(HashMap::new()),
            proof_max: proof::MAX,
            proofs: Mutex::default(),
        }
    }

    /// Asks visitors for a proof of a few tries only: on the computer of a developer it stops
    /// nobody, and shows that the page answers it.
    #[must_use]
    pub fn with_quick_proofs(mut self) -> Self {
        self.proof_max = 20;
        self
    }

    /// The app the tickets are for, once its first version is installed: a server opens an
    /// address before it knows which app comes.
    pub fn set_app(&self, app: impl Into<String>) {
        *self.app.write().unwrap_or_else(PoisonError::into_inner) = app.into();
    }

    fn app(&self) -> String {
        self.app
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn mac(&self) -> Hmac<Sha256> {
        self.mac.clone()
    }

    fn now(&self) -> i64 {
        self.clock
            .now()
            .parse::<jiff::Timestamp>()
            .map_or(0, jiff::Timestamp::as_second)
    }

    /// Issues a ticket for `actor` in request `rid`, living `seconds` (capped by the contract).
    ///
    /// # Errors
    /// When the claims break the contract (an id of the wrong form).
    pub fn issue_claims(
        &self,
        actor: TicketClaimsActor,
        rid: &str,
        seconds: i64,
        hops: u32,
    ) -> Result<String, IssueError> {
        let max = match actor {
            TicketClaimsActor::Job { .. } => JOB_TICKET_SECONDS,
            _ => USER_TICKET_SECONDS,
        };
        let iat = self.now();
        let mut claims = serde_json::json!({
            "v": 1,
            "host": self.host,
            "app": self.app(),
            "rid": rid,
            "actor": actor,
            "iat": iat,
            "exp": iat + seconds.clamp(1, max),
        });
        if hops > 0
            && let Some(claims) = claims.as_object_mut()
        {
            claims.insert("hops".to_owned(), hops.into());
        }
        // Read back through the contract's types: what is issued is what is accepted.
        let claims: TicketClaims =
            serde_json::from_value(claims).map_err(|e| IssueError::Claims(e.to_string()))?;
        let json = serde_json::to_vec(&claims).map_err(|e| IssueError::Claims(e.to_string()))?;
        let signed = format!("{PREFIX}.{}", B64.encode(json));
        let mut mac = self.mac();
        mac.update(signed.as_bytes());
        Ok(format!(
            "{signed}.{}",
            B64.encode(mac.finalize().into_bytes())
        ))
    }

    /// Checks a ticket as `verifyTicket` does: form, MAC in constant time before anything is
    /// read, then the claims, `iat`, `exp`, the app and the host, and whether it was given back.
    ///
    /// # Errors
    /// The first problem found.
    pub fn verify(&self, ticket: &str) -> Result<TicketClaims, TicketProblem> {
        let mut parts = ticket.split('.');
        let (Some(PREFIX), Some(body), Some(mac), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(TicketProblem::Malformed);
        };
        if !(16..=3000).contains(&body.len()) || mac.len() != 43 {
            return Err(TicketProblem::Malformed);
        }
        let mac = B64.decode(mac).map_err(|_| TicketProblem::Malformed)?;
        let mut check = self.mac();
        check.update(PREFIX.as_bytes());
        check.update(b".");
        check.update(body.as_bytes());
        check
            .verify_slice(&mac)
            .map_err(|_| TicketProblem::BadMac)?;
        let json = B64.decode(body).map_err(|_| TicketProblem::Malformed)?;
        let claims: TicketClaims =
            serde_json::from_slice(&json).map_err(|_| TicketProblem::Malformed)?;
        let now = self.now();
        if claims.iat > now + SKEW_SECONDS {
            return Err(TicketProblem::NotYetValid);
        }
        if claims.exp <= now && self.extended_until(ticket) <= now {
            return Err(TicketProblem::Expired);
        }
        if claims.app.as_str() != self.app() {
            return Err(TicketProblem::WrongApp);
        }
        if claims.host.as_str() != self.host {
            return Err(TicketProblem::WrongHost);
        }
        if self.revoked_map().contains_key(ticket) {
            return Err(TicketProblem::Revoked);
        }
        Ok(claims)
    }

    /// Forgets a ticket before it expires: the calls of a finished request are refused.
    pub fn revoke(&self, ticket: &str) {
        let Ok(claims) = self.verify(ticket) else {
            return;
        };
        let now = self.now();
        let mut revoked = self.revoked_map();
        revoked.retain(|_, exp| *exp > now);
        revoked.insert(ticket.to_owned(), claims.exp);
        self.extended_map().remove(ticket);
    }

    /// Lets a request that is still being answered go on, as long again as a person's ticket: the
    /// front door asks once it read again that they may.
    pub fn extend(&self, ticket: &str) {
        if self.verify(ticket).is_err() {
            return;
        }
        let now = self.now();
        let mut extended = self.extended_map();
        extended.retain(|_, until| *until > now);
        extended.insert(ticket.to_owned(), now + USER_TICKET_SECONDS);
    }

    fn extended_until(&self, ticket: &str) -> i64 {
        self.extended_map().get(ticket).copied().unwrap_or(0)
    }

    fn extended_map(&self) -> std::sync::MutexGuard<'_, HashMap<String, i64>> {
        self.extended.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn revoked_map(&self) -> std::sync::MutexGuard<'_, HashMap<String, i64>> {
        self.revoked.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The claims an [`Actor`] stands for, until people and sessions reach the host (C10): a
    /// person gets a fresh session id and no access level, a job's run is its request.
    fn claims_of(actor: &Actor, rid: &str, now: i64) -> Option<(TicketClaimsActor, i64)> {
        let value = match actor {
            Actor::User(person) => serde_json::json!({
                "kind": "user",
                "person": person,
                "session": format!("ses_{}", random_ulid().ok()?),
                "access": [],
                "assurance": { "method": "company", "at": now },
            }),
            Actor::Job(name) => serde_json::json!({ "kind": "job", "name": name, "run": rid }),
            Actor::App(app) => serde_json::json!({ "kind": "app", "app": app }),
            Actor::Anyone(id) => serde_json::json!({ "kind": "anyone", "id": id }),
            Actor::Guest(id) => serde_json::json!({ "kind": "guest", "id": id }),
            Actor::Machine { id, key } => {
                serde_json::json!({ "kind": "machine", "machine": id, "key": key, "access": [] })
            }
            Actor::None => return None,
        };
        let seconds = match actor {
            Actor::Job(_) => JOB_TICKET_SECONDS,
            _ => USER_TICKET_SECONDS,
        };
        Some((serde_json::from_value(value).ok()?, seconds))
    }
}

/// 26 characters of Crockford base32 from 130 random bits: the form of a ULID, for ids that only
/// need to be unique.
fn random_ulid() -> Result<String, getrandom::Error> {
    const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let mut bytes = [0_u8; 26];
    getrandom::fill(&mut bytes)?;
    Ok(bytes
        .iter()
        .map(|b| char::from(ALPHABET.get(usize::from(b % 32)).copied().unwrap_or(b'0')))
        .collect())
}

impl Tickets for SignedTickets {
    fn resolve(&self, ticket: &str) -> Option<Actor> {
        let claims = self.verify(ticket).ok()?;
        Some(match claims.actor {
            TicketClaimsActor::User { person, .. } => Actor::User(person.to_string()),
            TicketClaimsActor::Job { name, .. } => Actor::Job(name.to_string()),
            TicketClaimsActor::App { app } => Actor::App(app.to_string()),
            TicketClaimsActor::Anyone { id } => Actor::Anyone(id.to_string()),
            TicketClaimsActor::Guest { id } => Actor::Guest(id.to_string()),
            TicketClaimsActor::Machine { machine, key, .. } => Actor::Machine {
                id: machine.to_string(),
                key: key.to_string(),
            },
        })
    }

    fn hops(&self, ticket: &str) -> u32 {
        let hops = self.verify(ticket).ok().and_then(|claims| claims.hops);
        hops.and_then(|hops| u32::try_from(hops).ok()).unwrap_or(0)
    }
}

impl TicketIssuer for SignedTickets {
    fn issue_after(&self, actor: Actor, hops: u32) -> Option<String> {
        let rid = format!("req_{}", random_ulid().ok()?);
        let (actor, seconds) = Self::claims_of(&actor, &rid, self.now())?;
        self.issue_claims(actor, &rid, seconds, hops).ok()
    }

    fn revoke(&self, ticket: &str) {
        Self::revoke(self, ticket);
    }

    fn extend(&self, ticket: &str) {
        Self::extend(self, ticket);
    }

    fn visitor(&self, network: &str) -> Option<String> {
        let now = self.clock.now();
        let day = now.get(..10)?;
        let mut mac = self.mac();
        // No ticket starts so: a visitor's id never signs one.
        mac.update(format!("visitor|{day}|{network}").as_bytes());
        let hex: String = mac
            .finalize()
            .into_bytes()
            .iter()
            .take(8)
            .map(|b| format!("{b:02x}"))
            .collect();
        Some(format!("v_{hex}"))
    }

    fn challenge(&self, action: &str, given: Option<&str>) -> Option<String> {
        let now = self.now();
        if let Some(given) = given {
            let mut used = self.proofs.lock().unwrap_or_else(PoisonError::into_inner);
            if proof::answers(self.mac(), action, now, given, &mut used) {
                return None;
            }
        }
        // Without randomness, a challenge nobody can answer.
        Some(proof::challenge(self.mac(), action, now, self.proof_max).unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issues_and_revokes() {
        let book = TicketBook::new();
        let ticket = book.issue(Actor::User("usr_dev".into())).unwrap();
        assert_eq!(book.resolve(&ticket), Some(Actor::User("usr_dev".into())));
        book.revoke(&ticket);
        assert_eq!(book.resolve(&ticket), None);
    }

    const KEY: [u8; 32] = [
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
        25, 26, 27, 28, 29, 30, 31,
    ];
    /// `issueTicket(fixtures/ticket-claims/valid/user.json)` under `KEY`, by `ticket.ts`.
    const FROM_TYPESCRIPT: &str = "sft1.eyJ2IjoxLCJob3N0IjoiaW5zdC1tb3JlYXUtMSIsImFwcCI6Im1vcmVhdS5jcm0iLCJyaWQiOiJyZXFfOGYyYyIsImFjdG9yIjp7ImtpbmQiOiJ1c2VyIiwicGVyc29uIjoicGVyXzAxSkZYQUFBQUFBQUFBQUFBQUFBQ0tBSlJFIiwic2Vzc2lvbiI6InNlc18wMUpGWEFBQUFBQUFBQUFBQUFBQUNLQUpSRSIsImFjY2VzcyI6WyJ3cml0ZSIsInNhbGVzIl0sImFzc3VyYW5jZSI6eyJtZXRob2QiOiJwYXNza2V5IiwiYXQiOjE3OTc0OTM4MDB9fSwiaWF0IjoxNzk3NDk4MDAwLCJleHAiOjE3OTc0OTg5MDB9.hx1PXG6J7sXKpz-iW3AyRb6Z086Ki8QtutGiIcsCATU";
    const PERSON: &str = "per_01JFXAAAAAAAAAAAAAAACKAJRE";

    fn signed(at: &str) -> SignedTickets {
        SignedTickets::with_key(KEY, "inst-moreau-1", "moreau.crm", Clock::Fixed(at.into()))
    }

    #[test]
    fn reads_a_typescript_ticket() {
        // Issued at 09:00:00, for 15 minutes.
        let tickets = signed("2026-12-17T09:01:00Z");
        assert_eq!(
            tickets.resolve(FROM_TYPESCRIPT),
            Some(Actor::User(PERSON.into()))
        );
        let claims = tickets.verify(FROM_TYPESCRIPT).unwrap();
        assert_eq!(claims.rid.as_str(), "req_8f2c");
    }

    #[test]
    fn refuses_what_verify_ticket_refuses() {
        let at = |t: &str| signed(t).verify(FROM_TYPESCRIPT).err();
        assert_eq!(at("2026-12-17T09:15:00Z"), Some(TicketProblem::Expired));
        assert_eq!(at("2026-12-17T08:59:00Z"), Some(TicketProblem::NotYetValid));
        // 30 seconds of skew are allowed.
        assert_eq!(at("2026-12-17T08:59:31Z"), None);
        let clock = Clock::Fixed("2026-12-17T09:01:00Z".into());
        let other_app =
            SignedTickets::with_key(KEY, "inst-moreau-1", "moreau.notes", clock.clone());
        assert_eq!(
            other_app.verify(FROM_TYPESCRIPT).err(),
            Some(TicketProblem::WrongApp)
        );
        let other_host = SignedTickets::with_key(KEY, "inst-other", "moreau.crm", clock.clone());
        assert_eq!(
            other_host.verify(FROM_TYPESCRIPT).err(),
            Some(TicketProblem::WrongHost)
        );
        let other_key = SignedTickets::with_key([7; 32], "inst-moreau-1", "moreau.crm", clock);
        assert_eq!(
            other_key.verify(FROM_TYPESCRIPT).err(),
            Some(TicketProblem::BadMac)
        );
        let tickets = signed("2026-12-17T09:01:00Z");
        let mut forged = FROM_TYPESCRIPT.to_owned();
        forged.replace_range(10..11, "A");
        assert_eq!(tickets.verify(&forged).err(), Some(TicketProblem::BadMac));
        assert_eq!(
            tickets.verify("tkt_x").err(),
            Some(TicketProblem::Malformed)
        );
        assert_eq!(
            tickets.verify(&format!("{FROM_TYPESCRIPT}.x")).err(),
            Some(TicketProblem::Malformed)
        );
    }

    /// The same ticket is checked by `ticket.test.ts`: the bytes are the contract's.
    #[test]
    fn issues_the_bytes_typescript_reads() {
        let tickets = signed("2026-12-17T09:00:00Z");
        let actor = serde_json::from_value(serde_json::json!({
            "kind": "job", "name": "nightly-sync", "run": "nightly-sync@2026-12-17T02:00:00Z",
        }))
        .unwrap();
        let ticket = tickets.issue_claims(actor, "run_nightly", 3600, 0).unwrap();
        assert_eq!(ticket, FROM_RUST);
        assert_eq!(
            tickets.resolve(&ticket),
            Some(Actor::Job("nightly-sync".into()))
        );
    }
    const FROM_RUST: &str = "sft1.eyJhY3RvciI6eyJraW5kIjoiam9iIiwibmFtZSI6Im5pZ2h0bHktc3luYyIsInJ1biI6Im5pZ2h0bHktc3luY0AyMDI2LTEyLTE3VDAyOjAwOjAwWiJ9LCJhcHAiOiJtb3JlYXUuY3JtIiwiZXhwIjoxNzk3NTAxNjAwLCJob3N0IjoiaW5zdC1tb3JlYXUtMSIsImlhdCI6MTc5NzQ5ODAwMCwicmlkIjoicnVuX25pZ2h0bHkiLCJ2IjoxfQ.MLgMDg4Rbe7L1Yh4kWBhK_kyDMtNMd2l-EZLc659uPk";

    #[test]
    fn caps_lifetimes_and_refuses_bad_ids() {
        let tickets = signed("2026-12-17T09:00:00Z");
        let ticket = tickets.issue(Actor::User(PERSON.into())).unwrap();
        let claims = tickets.verify(&ticket).unwrap();
        assert_eq!(claims.exp - claims.iat, USER_TICKET_SECONDS);
        assert_eq!(tickets.issue(Actor::User("local-developer".into())), None);
        assert_eq!(tickets.issue(Actor::None), None);
        let ulid = PERSON.trim_start_matches("per_");
        let machine = Actor::Machine {
            id: format!("mch_{ulid}"),
            key: format!("key_{ulid}"),
        };
        let ticket = tickets.issue(machine.clone()).unwrap();
        assert_eq!(tickets.resolve(&ticket), Some(machine));
        let id = tickets.visitor("203.0.113.7").unwrap();
        assert_eq!(tickets.visitor("203.0.113.7").as_ref(), Some(&id));
        assert_ne!(tickets.visitor("203.0.113.8").as_ref(), Some(&id));
        let visitor = Actor::Anyone(id);
        let ticket = tickets.issue(visitor.clone()).unwrap();
        assert_eq!(tickets.resolve(&ticket), Some(visitor));
        let guest = Actor::Guest("gst_01JFGZ4V8N3Q5R7T9WBXCYDZ0A".into());
        let ticket = tickets.issue(guest.clone()).unwrap();
        assert_eq!(tickets.resolve(&ticket), Some(guest));
        let job = tickets.issue(Actor::Job("queue:main".into())).unwrap();
        let claims = tickets.verify(&job).unwrap();
        assert_eq!(claims.exp - claims.iat, JOB_TICKET_SECONDS);
    }

    #[test]
    fn a_ticket_says_how_many_apps_led_to_it() {
        let tickets = signed("2026-12-17T09:00:00Z");
        let app = Actor::App("moreau.notes".into());
        let ticket = tickets.issue_after(app.clone(), 3).unwrap();
        assert_eq!(tickets.resolve(&ticket), Some(app));
        assert_eq!(tickets.hops(&ticket), 3);
        assert_eq!(tickets.hops(FROM_TYPESCRIPT), 0);
        assert_eq!(tickets.hops("tkt_x"), 0);
    }

    #[test]
    fn an_extended_ticket_goes_on_until_it_is_given_back() {
        let mut tickets = signed("2026-12-17T09:00:00Z");
        let ticket = tickets.issue(Actor::User(PERSON.into())).unwrap();
        tickets.clock = Clock::Fixed("2026-12-17T09:14:00Z".into());
        TicketIssuer::extend(&tickets, &ticket);
        tickets.clock = Clock::Fixed("2026-12-17T09:28:00Z".into());
        assert!(tickets.resolve(&ticket).is_some());
        TicketIssuer::revoke(&tickets, &ticket);
        assert_eq!(tickets.resolve(&ticket), None);
        // One that is over is not brought back.
        TicketIssuer::extend(&tickets, &ticket);
        assert_eq!(tickets.resolve(&ticket), None);
    }

    #[test]
    fn a_given_back_ticket_is_refused() {
        let tickets = signed("2026-12-17T09:00:00Z");
        let ticket = tickets.issue(Actor::User(PERSON.into())).unwrap();
        TicketIssuer::revoke(&tickets, &ticket);
        assert_eq!(tickets.verify(&ticket).err(), Some(TicketProblem::Revoked));
        assert_eq!(tickets.resolve(&ticket), None);
    }
}
