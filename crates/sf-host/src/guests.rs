//! The guests of one app: people who are no members of the Organization, exist in this app alone,
//! and sign in with a code sent by mail. Kept in the host's own store, never in the app's data:
//! the app knows a guest by their id. The same rules as `Guests` of host-core.

use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::{Value, json};
use sf_core::access::ids::ulid;
use sf_core::host::{ErrorKind, HostError, OpResult};
use sha2::{Digest as _, Sha256};

use crate::clock::format_timestamp;
use crate::store::{Rate, Store, millis, store_error, text};

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS guest (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS guest_code (email TEXT PRIMARY KEY, code TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS guest_session (token TEXT PRIMARY KEY, guest TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS guest_link (token TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, page TEXT NOT NULL, params TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS guest_erased (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
";

/// How long the code sent by mail works.
pub const GUEST_CODE_SECONDS: i64 = 600;
const CODE_DIGITS: usize = 6;
const CODE_ATTEMPTS: i64 = 5;
const HOUR: i64 = 3600;
/// The codes one address gets in an hour.
const CODES_PER_HOUR: i64 = 5;
/// The mails one address gets in an hour because it is invited.
const INVITATIONS_PER_HOUR: i64 = 5;
/// The codes one visitor asks for in an hour, whatever the addresses.
const CODES_PER_VISITOR: i64 = 20;
const DAY: i64 = 24 * HOUR;
/// A guest signs in again after 30 days.
const SESSION_SECONDS: i64 = 30 * DAY;

/// How the guests of an app come in, and how the server writes to them.
#[derive(Clone)]
pub struct GuestEntry {
    /// The name of the app in the mails.
    pub app: String,
    /// Whoever asks may come; otherwise only who is invited.
    pub open: bool,
    /// What the app opens to them, as its manifest lists it (the targets of `guests.sign-in`).
    pub targets: Vec<String>,
    pub mail: Arc<dyn GuestMail>,
}

/// The mails of the server itself to the guests of an app.
pub trait GuestMail: Send + Sync {
    /// The public address of the app, with no `/` at its end.
    fn origin(&self) -> String;
    /// Mails `to`. `ttl`: how many seconds it is worth something, for a mail that waits.
    fn send(&self, to: &str, subject: &str, text: &str, ttl: i64);
}

/// A guest and the session they opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GuestSession {
    pub token: String,
    /// How many seconds it lasts.
    pub seconds: i64,
}

/// An address as it is kept, or `None` when it is none.
fn address_of(email: &str) -> Option<String> {
    let address = email.trim().to_lowercase();
    let (name, domain) = address.split_once('@')?;
    let plain = |part: &str, most: usize| {
        (1..=most).contains(&part.chars().count())
            && !part
                .chars()
                .any(|c| c.is_whitespace() || "@<>()\",;:".contains(c))
    };
    (plain(name, 64) && plain(domain, 189)).then_some(address)
}

fn no_randomness(error: getrandom::Error) -> HostError {
    HostError::new(ErrorKind::Internal, format!("No randomness: {error}"))
}

fn random<const N: usize>() -> Result<[u8; N], HostError> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(no_randomness)?;
    Ok(bytes)
}

fn digits() -> Result<String, HostError> {
    let mut out = String::new();
    while out.len() < CODE_DIGITS {
        // 250 and over would make the first digits come more often.
        for byte in random::<CODE_DIGITS>()?.iter().filter(|b| **b < 250) {
            if out.len() < CODE_DIGITS {
                out.push(char::from(b'0' + byte % 10));
            }
        }
    }
    Ok(out)
}

fn hash(secret: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(secret.as_bytes()))
}

fn sql<T>(result: Result<T, rusqlite::Error>) -> Result<T, HostError> {
    result.map_err(|e| store_error(&e))
}

fn timestamp(seconds: i64) -> String {
    jiff::Timestamp::from_second(seconds)
        .map(format_timestamp)
        .unwrap_or_default()
}

impl GuestEntry {
    /// Invites the guest of `guests.invite`: the mail gives no right, they sign in with a code.
    pub(crate) fn invite(&self, invited: Option<(String, String)>, args: &Value) -> OpResult {
        let Some((id, email)) = invited else {
            return Err(HostError {
                retry_after: Some(HOUR.unsigned_abs()),
                ..HostError::new(
                    ErrorKind::RateLimited,
                    "This address was invited too often: try again in an hour.",
                )
            });
        };
        let Self { app, mail, .. } = self;
        let url = format!("{}{}", mail.origin(), text(args, "path").unwrap_or("/"));
        mail.send(
            &email,
            &format!("You are invited to {app}"),
            &format!(
                "Hello,\n\nYou are invited to {app}: {url}\n\nSign in there with this address: we mail you a code, there is no password.\n"
            ),
            7 * DAY,
        );
        Ok(json!({ "id": id }))
    }

    /// Mails the code a guest asked for.
    pub(crate) fn send_code(&self, to: &str, code: &str) {
        let minutes = GUEST_CODE_SECONDS / 60;
        self.mail.send(
            to,
            &format!("{code} is your sign-in code"),
            &format!(
                "Hello,\n\nYour code to sign in to {}: {code}\n\nIt works for {minutes} minutes. If you did not ask for it, ignore this mail.\n",
                self.app
            ),
            GUEST_CODE_SECONDS,
        );
    }
}

impl Store {
    fn guest_with(&self, address: &str) -> Result<Option<String>, HostError> {
        let found = self.conn().query_row(
            "SELECT id FROM guest WHERE email = ?1",
            params![address],
            |row| row.get(0),
        );
        sql(found.optional())
    }

    fn guest_made(&self, address: &str, now: i64) -> Result<String, HostError> {
        let id = format!("gst_{}", ulid(now.unsigned_abs() * 1000, random()?));
        sql(self.conn().execute(
            "INSERT INTO guest (id, email, created, seen) VALUES (?1, ?2, ?3, ?3) ON CONFLICT (email) DO NOTHING",
            params![id, address, now],
        ))?;
        Ok(self.guest_with(address)?.unwrap_or(id))
    }

    fn guest_counts(&self, what: &str, who: &str, max: i64, now: &str) -> Result<bool, HostError> {
        let taken = self.rate_take(&format!("guest:{what}:{who}"), max, 1, HOUR, now)?;
        Ok(matches!(taken, Rate::Taken { .. }))
    }

    /// The guest who has this address, made when there is none, with the address as it is kept.
    /// `None`: it is no address, or got too many invitations.
    pub(crate) fn invite_guest(
        &self,
        email: &str,
        now: &str,
    ) -> Result<Option<(String, String)>, HostError> {
        let Some(address) = address_of(email) else {
            return Ok(None);
        };
        if !self.guest_counts("invite", &address, INVITATIONS_PER_HOUR, now)? {
            return Ok(None);
        }
        Ok(Some((
            self.guest_made(&address, millis(now)? / 1000)?,
            address,
        )))
    }

    /// The guests that `which` keeps, as an app reads them.
    fn guests(&self, which: &str, params: impl rusqlite::Params) -> Result<Vec<Value>, HostError> {
        let read = || {
            self.conn()
                .prepare_cached(&format!(
                    "SELECT id, email, created, seen FROM guest {which}"
                ))?
                .query_map(params, |row| {
                    Ok(json!({
                        "id": row.get::<_, String>(0)?,
                        "email": row.get::<_, String>(1)?,
                        "created_at": timestamp(row.get(2)?),
                        "seen_at": timestamp(row.get(3)?),
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()
        };
        sql(read())
    }

    /// `guests.get`.
    pub(crate) fn guest(&self, args: &Value) -> OpResult {
        let found = self.guests("WHERE id = ?1", params![text(args, "id")])?;
        Ok(json!({ "guest": found.first() }))
    }

    /// `guests.list`: by id, after `after`; `seen_before`: those last seen before.
    pub(crate) fn guest_list(&self, args: &Value) -> OpResult {
        let before = match text(args, "seen_before") {
            // The same as the cloud, whose moments have milliseconds.
            Some(at) => (millis(at)? + 999).div_euclid(1000),
            None => i64::MAX,
        };
        let after = text(args, "after").unwrap_or_default();
        let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(50);
        let found = self.guests(
            "WHERE id > ?1 AND seen < ?2 ORDER BY id LIMIT ?3",
            params![after, before, limit],
        )?;
        Ok(json!({ "guests": found }))
    }

    /// `guests.remove`: signed out everywhere, and unknown. Their rows are the app's to erase.
    pub(crate) fn remove_guest(&self, args: &Value, now: &str) -> OpResult {
        let id = text(args, "id");
        let at = millis(now)? / 1000;
        let remove = || {
            let all = self.conn().unchecked_transaction()?;
            all.execute("DELETE FROM guest_session WHERE guest = ?1", params![id])?;
            all.execute(
                "DELETE FROM guest_code WHERE email IN (SELECT email FROM guest WHERE id = ?1)",
                params![id],
            )?;
            // The counts of the hour hold the address too.
            all.execute(
                "DELETE FROM rate WHERE key IN (SELECT 'guest:' || w.value || ':' || email
                   FROM guest, json_each('[\"invite\",\"code\"]') AS w WHERE guest.id = ?1)",
                params![id],
            )?;
            let removed = all.execute("DELETE FROM guest WHERE id = ?1", params![id])?;
            if removed > 0 {
                all.execute(
                    "INSERT OR REPLACE INTO guest_erased (id, at) VALUES (?1, ?2)",
                    params![id, at],
                )?;
            }
            all.commit()?;
            Ok(removed > 0)
        };
        Ok(json!({ "removed": sql(remove())? }))
    }

    /// A code to send to this address, with the address as it is kept, or `None` when none leaves:
    /// nobody was invited there (unless `open`), it had too many, or this visitor asked for too
    /// many. Whoever asked is told the same.
    pub(crate) fn guest_code(
        &self,
        email: &str,
        open: bool,
        visitor: &str,
        now: &str,
    ) -> Result<Option<(String, String)>, HostError> {
        let Some(address) = address_of(email) else {
            return Ok(None);
        };
        if !self.guest_counts("visitor", visitor, CODES_PER_VISITOR, now)?
            || (!open && self.guest_with(&address)?.is_none())
            || !self.guest_counts("code", &address, CODES_PER_HOUR, now)?
        {
            return Ok(None);
        }
        let at = millis(now)? / 1000;
        let code = digits()?;
        sql(self
            .conn()
            .execute("DELETE FROM guest_code WHERE expires <= ?1", params![at]))?;
        sql(self.conn().execute(
            "INSERT OR REPLACE INTO guest_code (email, code, expires) VALUES (?1, ?2, ?3)",
            params![address, hash(&code), at + GUEST_CODE_SECONDS],
        ))?;
        Ok(Some((address, code)))
    }

    /// Opens a session for the code sent by mail: right, in time, within 5 tries, once.
    pub(crate) fn sign_in_guest(
        &self,
        email: &str,
        code: &str,
        open: bool,
        now: &str,
    ) -> Result<Option<GuestSession>, HostError> {
        let Some(address) = address_of(email) else {
            return Ok(None);
        };
        let now = millis(now)? / 1000;
        // The try is counted before the code is read.
        sql(self.conn().execute(
            "UPDATE guest_code SET attempts = attempts + 1 WHERE email = ?1",
            params![address],
        ))?;
        let used = sql(self.conn().execute(
            "DELETE FROM guest_code WHERE email = ?1 AND code = ?2 AND expires > ?3 AND attempts <= ?4",
            params![address, hash(code.trim()), now, CODE_ATTEMPTS],
        ))?;
        if used == 0 {
            return Ok(None);
        }
        // Removed since the code left, or never invited: only an open app takes them.
        let guest = match self.guest_with(&address)? {
            None if open => self.guest_made(&address, now)?,
            None => return Ok(None),
            Some(guest) => guest,
        };
        let token = URL_SAFE_NO_PAD.encode(random::<32>()?);
        sql(self.conn().execute(
            "DELETE FROM guest_session WHERE expires <= ?1",
            params![now],
        ))?;
        sql(self.conn().execute(
            "INSERT INTO guest_session (token, guest, expires) VALUES (?1, ?2, ?3)",
            params![hash(&token), guest, now + SESSION_SECONDS],
        ))?;
        sql(self.conn().execute(
            "UPDATE guest SET seen = ?1 WHERE id = ?2",
            params![now, guest],
        ))?;
        Ok(Some(GuestSession {
            token,
            seconds: SESSION_SECONDS,
        }))
    }

    /// The id of the guest whose session `token` is, still open; their visit is noted, by day.
    pub(crate) fn known_guest(&self, token: &str, now: &str) -> Result<Option<String>, HostError> {
        let now = millis(now)? / 1000;
        let found: Option<(String, i64)> = sql(self
            .conn()
            .query_row(
                "SELECT g.id, g.seen FROM guest_session s JOIN guest g ON g.id = s.guest
                 WHERE s.token = ?1 AND s.expires > ?2",
                params![hash(token), now],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional())?;
        let Some((id, seen)) = found else {
            return Ok(None);
        };
        if now - seen >= DAY {
            sql(self
                .conn()
                .execute("UPDATE guest SET seen = ?1 WHERE id = ?2", params![now, id]))?;
        }
        Ok(Some(id))
    }

    /// `guests.link`: a link to one page, whose secret is told once. Only its hash is kept.
    pub(crate) fn make_link(&self, origin: &str, args: &Value, now: &str) -> OpResult {
        let at = millis(now)? / 1000;
        let id = format!("lnk_{}", ulid(at.unsigned_abs() * 1000, random()?));
        let token = URL_SAFE_NO_PAD.encode(random::<32>()?);
        let params = args.get("params").cloned().unwrap_or_else(|| json!({}));
        let seconds = args.get("seconds").and_then(Value::as_i64).unwrap_or(0);
        sql(self
            .conn()
            .execute("DELETE FROM guest_link WHERE expires <= ?1", params![at]))?;
        sql(self.conn().execute(
            "INSERT INTO guest_link (token, id, page, params, expires) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                hash(&token),
                id,
                text(args, "page"),
                params.to_string(),
                at + seconds
            ],
        ))?;
        let path = text(args, "path").unwrap_or("/");
        Ok(json!({ "id": id, "url": format!("{origin}{path}#link={token}") }))
    }

    /// `guests.unlink`.
    pub(crate) fn remove_link(&self, args: &Value) -> OpResult {
        let removed = sql(self.conn().execute(
            "DELETE FROM guest_link WHERE id = ?1",
            params![text(args, "id")],
        ))?;
        Ok(json!({ "removed": removed > 0 }))
    }

    /// What the link of this secret opens, while it holds.
    pub(crate) fn opened_link(&self, token: &str, now: &str) -> Result<Option<Value>, HostError> {
        let found = self.conn().query_row(
            "SELECT id, page, params FROM guest_link WHERE token = ?1 AND expires > ?2",
            params![hash(token), millis(now)? / 1000],
            |row| {
                let params: String = row.get(2)?;
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "page": row.get::<_, String>(1)?,
                    "params": serde_json::from_str::<Value>(&params).unwrap_or_else(|_| json!({})),
                }))
            },
        );
        sql(found.optional())
    }

    pub(crate) fn sign_out_guest(&self, token: &str) -> Result<(), HostError> {
        sql(self.conn().execute(
            "DELETE FROM guest_session WHERE token = ?1",
            params![hash(token)],
        ))?;
        Ok(())
    }
}

/// Signs every guest out of the app whose store is at `path` and ends its links, as a restore does.
///
/// # Errors
/// When the store cannot be written.
pub fn sign_guests_out(path: &std::path::Path) -> Result<(), rusqlite::Error> {
    let conn = Connection::open(path)?;
    // A store of before the guests has no such tables.
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch("DELETE FROM guest_session; DELETE FROM guest_code; DELETE FROM guest_link;")
}

/// Removes from `copy`, an older copy of the store `live`, the guests removed from `live` since.
/// Both are files no server uses.
///
/// # Errors
/// When one of the two cannot be read or written.
pub fn erase_guests_since(
    live: &std::path::Path,
    copy: &std::path::Path,
) -> Result<(), rusqlite::Error> {
    let live = Connection::open(live)?;
    live.execute_batch(SCHEMA)?;
    let erased = live
        .prepare("SELECT id, at FROM guest_erased")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<Vec<(String, i64)>, _>>()?;
    if erased.is_empty() {
        return Ok(());
    }
    let mut conn = Connection::open(copy)?;
    conn.execute_batch("PRAGMA secure_delete = ON")?;
    conn.execute_batch(SCHEMA)?;
    let all = conn.transaction()?;
    for (id, at) in erased {
        all.execute("DELETE FROM guest WHERE id = ?1", params![id])?;
        all.execute(
            "INSERT OR REPLACE INTO guest_erased (id, at) VALUES (?1, ?2)",
            params![id, at],
        )?;
    }
    all.commit()
}
