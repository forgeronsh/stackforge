//! The host's own store, one SQLite file: kv entries, blobs, the id counter and the audit chain.
//! The ops follow the in-memory host of `@stackforge/testing` line for line, so that both answer
//! the recordings alike.

use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde_json::{Map, Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};

use crate::audit::{self, AuditEvent, Entry};
use crate::clock::add_seconds;
use crate::disk::{Busy, Content, Disk, Incoming, StoredFile};
use crate::mail::{CapturedMail, Recipient};
use crate::mail_states::{self, MailChange, MailNews};

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS kv (resource TEXT NOT NULL, key TEXT NOT NULL, value BLOB NOT NULL, metadata TEXT, expires_at TEXT, PRIMARY KEY (resource, key));
CREATE INDEX IF NOT EXISTS kv_expires ON kv (expires_at) WHERE expires_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS blob (resource TEXT NOT NULL, key TEXT NOT NULL, body BLOB NOT NULL, content_type TEXT, metadata TEXT NOT NULL, uploaded_at TEXT NOT NULL, etag TEXT NOT NULL, PRIMARY KEY (resource, key));
CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY CHECK (id = 0), value INTEGER NOT NULL);
INSERT OR IGNORE INTO counter (id, value) VALUES (0, 0);
CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY, event TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mail (id TEXT PRIMARY KEY, at TEXT NOT NULL, idempotency_key TEXT, mail TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS mail_key ON mail (idempotency_key, at);
CREATE TABLE IF NOT EXISTS mail_trace (id TEXT PRIMARY KEY, at TEXT NOT NULL, subject TEXT NOT NULL, tag TEXT, thread TEXT);
CREATE INDEX IF NOT EXISTS mail_trace_at ON mail_trace (at);
CREATE TABLE IF NOT EXISTS mail_to (mail TEXT NOT NULL, email TEXT NOT NULL, person TEXT, status TEXT NOT NULL, at TEXT NOT NULL, reason TEXT, PRIMARY KEY (mail, email));
CREATE TABLE IF NOT EXISTS mail_alias (id TEXT PRIMARY KEY, mail TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mail_in (id TEXT PRIMARY KEY, at TEXT NOT NULL, box TEXT NOT NULL, sender TEXT NOT NULL, message_id TEXT, refs TEXT);
CREATE TABLE IF NOT EXISTS reply_address (secret TEXT PRIMARY KEY, box TEXT NOT NULL, thread TEXT NOT NULL, UNIQUE (box, thread));
CREATE TABLE IF NOT EXISTS preference (person TEXT PRIMARY KEY, value TEXT NOT NULL);
-- The answers of `ai.generate` that a key asks for again; `until` in ms.
CREATE TABLE IF NOT EXISTS ai_answer (key TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rate (key TEXT NOT NULL, until INTEGER NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY (key, until));
CREATE INDEX IF NOT EXISTS rate_until ON rate (until);
CREATE TABLE IF NOT EXISTS quota (name TEXT PRIMARY KEY, max INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS embed (site TEXT PRIMARY KEY);
";

pub struct Store {
    conn: Connection,
    disk: Disk,
    busy: Busy,
}

/// What an answer to a mail received needs of it.
pub(crate) struct ReceivedTrace {
    pub mailbox: String,
    pub sender: String,
    pub message_id: Option<String>,
    pub references: Option<String>,
}

/// A file as `blob.put` and the addresses write it.
pub(crate) struct NewFile<'a> {
    pub resource: &'a str,
    pub key: &'a str,
    pub content_type: Option<&'a str>,
    pub metadata: Option<&'a Value>,
    pub if_match: Option<&'a str>,
    pub only_new: bool,
}

pub(crate) fn disk_error(error: &std::io::Error) -> HostError {
    HostError::new(
        ErrorKind::Internal,
        format!("The files of the app cannot be read or written: {error}"),
    )
}

pub(crate) fn store_error(error: &rusqlite::Error) -> HostError {
    HostError::new(
        ErrorKind::Internal,
        format!("The host store failed: {error}"),
    )
}

/// Whether calls were counted ([`Store::rate_take`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rate {
    /// `remaining`: calls left before the next refusal.
    Taken { remaining: i64 },
    /// `retry_after`: seconds before they would be allowed.
    Full { retry_after: i64 },
}

/// The host's time in milliseconds.
pub(crate) fn millis(now: &str) -> Result<i64, HostError> {
    now.parse::<jiff::Timestamp>()
        .map(jiff::Timestamp::as_millisecond)
        .map_err(|_| HostError::new(ErrorKind::Internal, "The host clock is not readable."))
}

pub(crate) fn text<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

pub(crate) fn metadata_json(value: Option<&Value>) -> Option<String> {
    value.filter(|v| v.is_object()).map(Value::to_string)
}

fn parse_metadata(text: Option<String>) -> Value {
    text.and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null)
}

fn decode_cursor(args: &Value) -> Option<String> {
    text(args, "cursor")
        .and_then(|c| URL_SAFE_NO_PAD.decode(c.trim_end_matches('=')).ok())
        .map(|b| String::from_utf8_lossy(&b).into_owned())
}

fn limit(args: &Value) -> usize {
    args.get("limit")
        .and_then(Value::as_u64)
        .and_then(|l| usize::try_from(l).ok())
        .unwrap_or(1000)
}

impl Store {
    pub fn memory() -> Result<Self, rusqlite::Error> {
        Self::open(Connection::open_in_memory()?, Disk::temporary()?)
    }

    /// `host.sqlite`, and the folder `files` beside it.
    pub fn file(path: &Path) -> Result<Self, rusqlite::Error> {
        let store = Self::open(
            Connection::open(path)?,
            Disk::folder(path.with_file_name("files")),
        )?;
        let named = store
            .conn
            .prepare("SELECT file FROM blob WHERE file IS NOT NULL UNION SELECT file FROM upload")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        store.disk.sweep(&named);
        Ok(store)
    }

    fn open(conn: Connection, disk: Disk) -> Result<Self, rusqlite::Error> {
        // What is deleted leaves the file too, not only the tables.
        conn.execute_batch("PRAGMA secure_delete = ON")?;
        conn.execute_batch(SCHEMA)?;
        conn.execute_batch(crate::uploads::SCHEMA)?;
        conn.execute_batch(crate::guests::SCHEMA)?;
        // Files were first kept in the rows themselves (`body`); those stay readable there.
        for column in ["file TEXT", "size INTEGER"] {
            match conn.execute(&format!("ALTER TABLE blob ADD COLUMN {column}"), []) {
                Err(error) if !error.to_string().contains("duplicate column") => {
                    return Err(error);
                }
                _ => {}
            }
        }
        Ok(Self {
            conn,
            disk,
            busy: Busy::default(),
        })
    }

    pub(crate) fn conn(&self) -> &Connection {
        &self.conn
    }

    pub(crate) fn disk(&self) -> &Disk {
        &self.disk
    }

    pub(crate) fn busy(&self) -> &Busy {
        &self.busy
    }

    pub fn next_id(&self, prefix: &str) -> String {
        let value: i64 = self
            .conn
            .query_row(
                "UPDATE counter SET value = value + 1 WHERE id = 0 RETURNING value",
                [],
                |row| row.get(0),
            )
            .unwrap_or_default();
        format!("{prefix}_{value:04}")
    }

    /// Adds an event to the chain. In one transaction: while `stackforge dev` reloads, two hosts
    /// are open on the store for a moment, and each event must follow the last one written.
    pub fn append_audit(&self, entry: &Entry<'_>) -> Result<AuditEvent, rusqlite::Error> {
        // Rolled back when dropped before its commit.
        let transaction = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let appended = self.append_audit_locked(entry)?;
        transaction.commit()?;
        Ok(appended)
    }

    fn append_audit_locked(&self, entry: &Entry<'_>) -> Result<AuditEvent, rusqlite::Error> {
        let last: Option<(i64, String)> = self
            .conn
            .query_row(
                "SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let seq = last.as_ref().map_or(0, |(s, _)| s + 1);
        let event = audit::chain(
            entry,
            seq.unsigned_abs(),
            last.as_ref().map(|(_, h)| h.as_str()),
        );
        self.conn.execute(
            "INSERT INTO audit (seq, event, hash) VALUES (?1, ?2, ?3)",
            params![seq, event.0.to_string(), event.hash().unwrap_or_default()],
        )?;
        Ok(event)
    }

    /// Takes from the log the events of more than `days` days, the last one never, and gives how
    /// many; `count` alone takes nothing. A cut waits until a day of events is due, for it is an
    /// event too (`packages/host-core/src/audit-cut.ts` does the same).
    pub fn cut_audit(&self, days: u32, now: &str, count: bool) -> Result<i64, rusqlite::Error> {
        let transaction = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let read = |rest: &str, given: &[&str]| {
            self.conn
                .query_row(
                    &format!("SELECT seq, event FROM audit {rest} LIMIT 1"),
                    rusqlite::params_from_iter(given),
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()
        };
        let event = |text: &str| AuditEvent(serde_json::from_str(text).unwrap_or(Value::Null));
        let before = |ago: u32| add_seconds(now, i64::from(ago) * -86_400).unwrap_or_default();
        let part = |of: &AuditEvent, key: &str| {
            let text = of.0.get(key).and_then(Value::as_str);
            text.unwrap_or_default().to_owned()
        };
        let (Some(first), Some(last)) =
            (read("ORDER BY seq", &[])?, read("ORDER BY seq DESC", &[])?)
        else {
            return Ok(0);
        };
        // Nothing is a day late yet.
        let late = before(if count { days } else { days + 1 });
        if part(&event(&first.1), "at") >= late {
            return Ok(0);
        }
        let kept = "WHERE json_extract(event, '$.at') >= ?1 ORDER BY seq";
        let start = read(kept, &[before(days).as_str()])?.unwrap_or_else(|| last.clone());
        let gone = start.0 - first.0;
        if count || gone == 0 {
            return Ok(gone);
        }
        let last = event(&last.1);
        self.append_audit_locked(&Entry {
            at: now.to_owned(),
            app_id: &part(&last, "app_id"),
            app_version: &part(&last, "app_version"),
            op: audit::CUT,
            resource: None,
            decision: "allow",
            reason: None,
            actor: &sf_core::host::Actor::Job(audit::CUT_BY.to_owned()),
            request_id: None,
            data_domain: None,
            permission: None,
            details: Some(&audit::cut_details(days, &event(&start.1))),
        })?;
        self.conn
            .execute("DELETE FROM audit WHERE seq < ?1", [start.0])?;
        transaction.commit()?;
        Ok(gone)
    }

    pub fn audit_events(&self) -> Result<Vec<AuditEvent>, rusqlite::Error> {
        let mut statement = self.conn.prepare("SELECT event FROM audit ORDER BY seq")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|r| r.map(|t| AuditEvent(serde_json::from_str(&t).unwrap_or(Value::Null))))
            .collect()
    }

    /// The mail sent with this idempotency key at or after `since`, if any.
    pub fn mail_with_key(&self, key: &str, since: &str) -> Result<Option<String>, HostError> {
        self.conn
            .query_row(
                "SELECT id FROM mail WHERE idempotency_key = ?1 AND at >= ?2 ORDER BY at DESC LIMIT 1",
                params![key, since],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    /// The mail that `id` names: its own, or the one its idempotency key had already sent.
    pub fn mail_named(&self, id: &str) -> Result<Option<String>, HostError> {
        self.conn
            .query_row(
                "SELECT id FROM mail_trace WHERE id = ?1
                 UNION ALL SELECT mail FROM mail_alias WHERE id = ?1 LIMIT 1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    /// `id` did not leave: its key had already sent `mail`.
    pub fn alias_mail(&self, id: &str, mail: &str) -> Result<(), HostError> {
        self.conn
            .execute(
                "INSERT OR IGNORE INTO mail_alias (id, mail) VALUES (?1, ?2)",
                params![id, mail],
            )
            .map(drop)
            .map_err(|e| store_error(&e))
    }

    /// Notes who a mail goes to, for `email.get`: kept 30 days, without the content.
    pub(crate) fn trace_mail(
        &self,
        mail: &CapturedMail,
        thread: Option<&str>,
        recipients: &[Recipient],
        status: &str,
        now: &str,
    ) -> Result<(), HostError> {
        let old = add_seconds(now, -30 * 86_400).unwrap_or_default();
        let write = || -> Result<(), rusqlite::Error> {
            for table in ["mail_to", "mail_alias"] {
                self.conn.execute(
                    &format!(
                        "DELETE FROM {table} WHERE mail IN (SELECT id FROM mail_trace WHERE at < ?1)"
                    ),
                    params![old],
                )?;
            }
            self.conn
                .execute("DELETE FROM mail_trace WHERE at < ?1", params![old])?;
            self.conn.execute(
                "INSERT INTO mail_trace (id, at, subject, tag, thread) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![mail.message_id, now, mail.subject, mail.tag, thread],
            )?;
            for to in recipients {
                self.conn.execute(
                    "INSERT OR IGNORE INTO mail_to (mail, email, person, status, at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![mail.message_id, to.email.to_lowercase(), to.person, status, now],
                )?;
            }
            Ok(())
        };
        write().map_err(|e| store_error(&e))
    }

    /// What became of a mail (`email.get`); null when it is unknown.
    pub fn mail_state(&self, asked: &str) -> OpResult {
        let Some(id) = self.mail_named(asked)? else {
            return Ok(json!({ "mail": null }));
        };
        let read = || -> Result<Value, rusqlite::Error> {
            let mut statement = self.conn.prepare(
                "SELECT email, person, status, at, reason FROM mail_to WHERE mail = ?1 ORDER BY rowid",
            )?;
            let mut statuses = Vec::new();
            let mut recipients = Vec::new();
            let mut rows = statement.query(params![id])?;
            while let Some(row) = rows.next()? {
                let (status, person): (String, Option<String>) = (row.get(2)?, row.get(1)?);
                let mut one = json!({
                    "status": status,
                    "at": row.get::<_, String>(3)?,
                    "reason": row.get::<_, Option<String>>(4)?,
                });
                if let Some(fields) = one.as_object_mut() {
                    match person {
                        Some(person) => fields.insert("person".to_owned(), json!(person)),
                        None => fields.insert("email".to_owned(), json!(row.get::<_, String>(0)?)),
                    };
                }
                statuses.push(status);
                recipients.push(one);
            }
            self.conn.query_row(
                "SELECT at, subject, tag, thread FROM mail_trace WHERE id = ?1",
                params![id],
                |row| {
                    Ok(json!({ "mail": {
                        "id": id,
                        "at": row.get::<_, String>(0)?,
                        "subject": row.get::<_, String>(1)?,
                        "tag": row.get::<_, Option<String>>(2)?,
                        "thread": row.get::<_, Option<String>>(3)?,
                        "status": mail_states::overall(&statuses),
                        "recipients": recipients,
                    }}))
                },
            )
        };
        read().map_err(|e| store_error(&e))
    }

    /// The mails of the last 30 days, sent (a line for each recipient) and received, latest
    /// first.
    pub(crate) fn mail_log(&self, limit: u32) -> OpResult {
        let read = || -> Result<Vec<Value>, rusqlite::Error> {
            self.conn
                .prepare(
                    "SELECT 'sent', m.id, t.at, t.email, t.status, t.reason, m.subject, NULL
                       FROM mail_to t JOIN mail_trace m ON m.id = t.mail
                     UNION ALL SELECT 'received', id, at, sender, 'received', NULL, NULL, box
                       FROM mail_in
                     ORDER BY 3 DESC, 2, 4 LIMIT ?1",
                )?
                .query_map(params![limit], |row| {
                    Ok(json!({
                        "direction": row.get::<_, String>(0)?,
                        "id": row.get::<_, String>(1)?,
                        "at": row.get::<_, String>(2)?,
                        "email": row.get::<_, String>(3)?,
                        "status": row.get::<_, String>(4)?,
                        "reason": row.get::<_, Option<String>>(5)?,
                        "subject": row.get::<_, Option<String>>(6)?,
                        "box": row.get::<_, Option<String>>(7)?,
                    }))
                })?
                .collect()
        };
        read().map(Value::Array).map_err(|e| store_error(&e))
    }

    /// What the provider's news change for the recipients of a mail, before `note_mail`.
    pub(crate) fn mail_changes(
        &self,
        id: &str,
        news: &MailNews,
        now: &str,
    ) -> Result<Vec<MailChange>, HostError> {
        let read = || -> Result<Vec<MailChange>, rusqlite::Error> {
            let mut statement = self.conn.prepare(
                "SELECT t.rowid, t.email, t.person, t.status, m.tag, m.thread
                 FROM mail_to t JOIN mail_trace m ON m.id = t.mail WHERE t.mail = ?1
                 ORDER BY t.rowid",
            )?;
            let mut rows = statement.query(params![id])?;
            let mut changes = Vec::new();
            while let Some(row) = rows.next()? {
                let (email, person): (String, Option<String>) = (row.get(1)?, row.get(2)?);
                let concerned = news
                    .email
                    .as_ref()
                    .is_none_or(|e| e.to_lowercase() == email);
                if !concerned || !mail_states::moves(&row.get::<_, String>(3)?, news.status) {
                    continue;
                }
                let reason = news.reason.as_deref().map(|text| match person {
                    Some(_) => mail_states::without_address(text, &email),
                    None => text.to_owned(),
                });
                changes.push(MailChange {
                    row: row.get(0)?,
                    mail: id.to_owned(),
                    tag: row.get(4)?,
                    thread: row.get(5)?,
                    email,
                    person,
                    status: news.status,
                    reason: reason.map(|r| r.chars().take(500).collect()),
                    at: now.to_owned(),
                });
            }
            Ok(changes)
        };
        read().map_err(|e| store_error(&e))
    }

    /// Notes these changes, which `email.get` then tells.
    pub(crate) fn note_mail(&self, changes: &[MailChange]) -> Result<(), HostError> {
        for change in changes {
            self.conn
                .execute(
                    "UPDATE mail_to SET status = ?2, at = ?3, reason = ?4 WHERE rowid = ?1",
                    params![change.row, change.status, change.at, change.reason],
                )
                .map_err(|e| store_error(&e))?;
        }
        Ok(())
    }

    /// Notes a mail received, for the answer to it: kept 30 days, never its content.
    pub(crate) fn add_received(
        &self,
        id: &str,
        now: &str,
        mail: &ReceivedTrace,
    ) -> Result<(), HostError> {
        let old = add_seconds(now, -30 * 86_400).unwrap_or_default();
        self.conn
            .execute("DELETE FROM mail_in WHERE at < ?1", params![old])
            .and_then(|_| {
                self.conn.execute(
                    "INSERT OR IGNORE INTO mail_in (id, at, box, sender, message_id, refs)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        id,
                        now,
                        mail.mailbox,
                        mail.sender,
                        mail.message_id,
                        mail.references
                    ],
                )
            })
            .map(drop)
            .map_err(|e| store_error(&e))
    }

    /// A mail received in the last 30 days.
    pub(crate) fn received(&self, id: &str) -> Result<Option<ReceivedTrace>, HostError> {
        self.conn
            .query_row(
                "SELECT box, sender, message_id, refs FROM mail_in WHERE id = ?1",
                params![id],
                |row| {
                    Ok(ReceivedTrace {
                        mailbox: row.get(0)?,
                        sender: row.get(1)?,
                        message_id: row.get(2)?,
                        references: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    /// The secret of the address of `thread` at `mailbox`, the same each time.
    pub(crate) fn reply_secret(&self, mailbox: &str, thread: &str) -> Result<String, HostError> {
        // 100 bits, in letters and digits that a person can read out: nobody guesses one.
        let mut random = [0_u8; 20];
        getrandom::fill(&mut random)
            .map_err(|e| HostError::new(ErrorKind::Internal, e.to_string()))?;
        let letters: Vec<char> = "0123456789abcdefghjkmnpqrstvwxyz".chars().collect();
        let secret: String = random
            .iter()
            .filter_map(|n| letters.get(usize::from(n % 32)))
            .collect();
        self.conn
            .execute(
                "INSERT OR IGNORE INTO reply_address (secret, box, thread) VALUES (?1, ?2, ?3)",
                params![secret, mailbox, thread],
            )
            .and_then(|_| {
                self.conn.query_row(
                    "SELECT secret FROM reply_address WHERE box = ?1 AND thread = ?2",
                    params![mailbox, thread],
                    |row| row.get(0),
                )
            })
            .map_err(|e| store_error(&e))
    }

    /// The box and the thread the address of a secret stands for.
    pub(crate) fn replied_to(&self, secret: &str) -> Result<Option<(String, String)>, HostError> {
        self.conn
            .query_row(
                "SELECT box, thread FROM reply_address WHERE secret = ?1",
                params![secret],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    pub fn save_mail(
        &self,
        id: &str,
        at: &str,
        key: Option<&str>,
        mail: &Value,
    ) -> Result<(), HostError> {
        self.conn
            .execute(
                "INSERT INTO mail (id, at, idempotency_key, mail) VALUES (?1, ?2, ?3, ?4)",
                params![id, at, key, mail.to_string()],
            )
            .map(drop)
            .map_err(|e| store_error(&e))
    }

    /// The preferences a person stored in this app, as canonical JSON.
    pub fn preferences(&self, person: &str) -> Result<Option<String>, HostError> {
        self.conn
            .query_row(
                "SELECT value FROM preference WHERE person = ?1",
                params![person],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    /// Replaces a person's preferences; `None` forgets them.
    pub fn set_preferences(&self, person: &str, value: Option<&str>) -> Result<(), HostError> {
        let result = match value {
            Some(value) => self.conn.execute(
                "INSERT INTO preference (person, value) VALUES (?1, ?2)
                 ON CONFLICT (person) DO UPDATE SET value = excluded.value",
                params![person, value],
            ),
            None => self
                .conn
                .execute("DELETE FROM preference WHERE person = ?1", params![person]),
        };
        result.map(drop).map_err(|e| store_error(&e))
    }

    /// `rate.take`: counts one call of the app's key, unless `max` calls already count in the
    /// window.
    pub fn take_rate(&self, args: &Value, now: &str) -> OpResult {
        let int = |key: &str| args.get(key).and_then(Value::as_i64).unwrap_or(1);
        // Under a name of its own: the app never counts on the host's counters.
        let key = format!("app:{}", text(args, "key").unwrap_or_default());
        Ok(
            match self.rate_take(&key, int("max"), 1, int("window_seconds"), now)? {
                Rate::Taken { remaining } => {
                    json!({ "allowed": true, "remaining": remaining, "retry_after": 0 })
                }
                Rate::Full { retry_after } => {
                    json!({ "allowed": false, "remaining": 0, "retry_after": retry_after })
                }
            },
        )
    }

    /// Counts `n` calls of `key`, unless more than `max` would then count in the window.
    ///
    /// Calls are counted by slots of 1/60 of the window, and a slot counts until all its calls
    /// have left the window: never more than `max` in any window (as `takeRate` of host-core).
    pub fn rate_take(
        &self,
        key: &str,
        max: i64,
        n: i64,
        window_seconds: i64,
        now: &str,
    ) -> Result<Rate, HostError> {
        let slots = self.rate_slots(key, now)?;
        let mut used: i64 = slots.iter().map(|(_, calls)| calls).sum();
        if used + n <= max {
            self.rate_spend(key, n, window_seconds, now)?;
            return Ok(Rate::Taken {
                remaining: max - used - n,
            });
        }
        // Allowed again once enough of the oldest calls have left the window.
        let free = slots.iter().find_map(|(until, calls)| {
            used -= calls;
            (used + n <= max).then_some(*until)
        });
        let retry_after = match free {
            Some(until) => (until - millis(now)? + 999) / 1000,
            None => window_seconds,
        };
        Ok(Rate::Full { retry_after })
    }

    /// The calls of `key` that still count.
    pub fn rate_used(&self, key: &str, now: &str) -> Result<i64, HostError> {
        Ok(self.rate_slots(key, now)?.iter().map(|(_, n)| n).sum())
    }

    /// Counts `n` calls of `key`, whatever its limit.
    pub fn rate_spend(
        &self,
        key: &str,
        n: i64,
        window_seconds: i64,
        now: &str,
    ) -> Result<(), HostError> {
        const SLOTS: i64 = 60;
        let window = window_seconds.saturating_mul(1000);
        let slot = (window + SLOTS - 1) / SLOTS;
        self.conn
            .execute(
                "INSERT INTO rate (key, until, calls) VALUES (?1, ?2, ?3)
                 ON CONFLICT (key, until) DO UPDATE SET calls = calls + excluded.calls",
                params![key, (millis(now)? / slot + 1) * slot + window, n],
            )
            .map_err(|e| store_error(&e))?;
        Ok(())
    }

    /// The slots of a key that still count at `now`, oldest first; the others are forgotten.
    fn rate_slots(&self, key: &str, now: &str) -> Result<Vec<(i64, i64)>, HostError> {
        let now = millis(now)?;
        let read = || {
            self.conn
                .execute("DELETE FROM rate WHERE until <= ?1", params![now])?;
            self.conn
                .prepare_cached("SELECT until, calls FROM rate WHERE key = ?1 ORDER BY until")?
                .query_map(params![key], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<Result<Vec<_>, rusqlite::Error>>()
        };
        read().map_err(|e| store_error(&e))
    }

    /// The sites that may show the app in a frame, in order.
    pub fn embeds(&self) -> Result<Vec<String>, HostError> {
        let read = || {
            self.conn
                .prepare_cached("SELECT site FROM embed ORDER BY site")?
                .query_map([], |row| row.get(0))?
                .collect::<Result<Vec<_>, rusqlite::Error>>()
        };
        read().map_err(|e| store_error(&e))
    }

    /// Replaces them, in one go.
    pub fn set_embeds(&self, sites: &[String]) -> Result<(), HostError> {
        let write = || {
            let all = self.conn.unchecked_transaction()?;
            all.execute("DELETE FROM embed", [])?;
            for site in sites {
                all.execute("INSERT OR IGNORE INTO embed (site) VALUES (?1)", [site])?;
            }
            all.commit()
        };
        write().map_err(|e| store_error(&e))
    }

    /// The limit set for a quota of the app; `None` without one.
    pub fn quota(&self, name: &str) -> Result<Option<i64>, HostError> {
        self.conn
            .prepare_cached("SELECT max FROM quota WHERE name = ?1")
            .and_then(|mut found| found.query_row(params![name], |row| row.get(0)).optional())
            .map_err(|e| store_error(&e))
    }

    pub fn set_quota(&self, name: &str, max: Option<i64>) -> Result<(), HostError> {
        match max {
            Some(max) => self.conn.execute(
                "INSERT OR REPLACE INTO quota (name, max) VALUES (?1, ?2)",
                params![name, max],
            ),
            None => self
                .conn
                .execute("DELETE FROM quota WHERE name = ?1", params![name]),
        }
        .and_then(|_| {
            // Near the new limit, the admins are told again.
            self.conn.execute(
                "DELETE FROM rate WHERE key = ?1",
                params![format!("host:nearly:{name}")],
            )
        })
        .map_err(|e| store_error(&e))?;
        Ok(())
    }

    /// The bytes of the files kept here.
    pub fn blob_bytes(&self) -> Result<i64, HostError> {
        self.conn
            .query_row(
                "SELECT coalesce(sum(coalesce(size, length(body))), 0) FROM blob",
                [],
                |row| row.get(0),
            )
            .map_err(|e| store_error(&e))
    }

    /// The answer kept for a key of `ai.generate`: the digest of its call, and its result.
    pub fn ai_answer(&self, key: &str, now: &str) -> Result<Option<(String, Value)>, HostError> {
        let kept: Option<(String, String)> = self
            .conn
            .execute(
                "DELETE FROM ai_answer WHERE until <= ?1",
                params![millis(now)?],
            )
            .and_then(|_| {
                self.conn
                    .query_row(
                        "SELECT digest, result FROM ai_answer WHERE key = ?1",
                        params![key],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()
            })
            .map_err(|e| store_error(&e))?;
        Ok(
            kept.map(|(digest, result)| {
                (digest, serde_json::from_str(&result).unwrap_or_default())
            }),
        )
    }

    /// Keeps an answer for 24 hours, unless it is too large for a row of the hosts in the cloud.
    pub fn remember_ai_answer(
        &self,
        key: &str,
        digest: &str,
        result: &Value,
        now: &str,
    ) -> Result<(), HostError> {
        let result = result.to_string();
        if result.len() > 1_900_000 {
            return Ok(());
        }
        self.conn
            .execute(
                "INSERT OR REPLACE INTO ai_answer (key, digest, result, until) VALUES (?1, ?2, ?3, ?4)",
                params![key, digest, result, millis(now)? + 86_400_000],
            )
            .map(drop)
            .map_err(|e| store_error(&e))
    }

    /// Every mail kept, oldest first, as [`crate::CapturedMail::to_json`] wrote it.
    pub fn mails(&self) -> Result<Vec<Value>, rusqlite::Error> {
        let mut statement = self.conn.prepare("SELECT mail FROM mail ORDER BY rowid")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|r| r.map(|t| serde_json::from_str(&t).unwrap_or(Value::Null)))
            .collect()
    }

    pub fn kv(&self, op: &str, resource: &str, args: &Value, now: &str) -> OpResult {
        let key = text(args, "key").unwrap_or_default();
        let base64 = text(args, "encoding") == Some("base64");
        match op {
            "kv.get" => {
                let row: Option<(Vec<u8>, Option<String>, Option<String>)> = self
                    .conn
                    .query_row(
                        "SELECT value, metadata, expires_at FROM kv WHERE resource = ?1 AND key = ?2 AND (expires_at IS NULL OR expires_at > ?3)",
                        params![resource, key, now],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                    )
                    .optional()
                    .map_err(|e| store_error(&e))?;
                Ok(match row {
                    None => json!({ "value": null, "metadata": null, "expires_at": null }),
                    Some((value, metadata, expires_at)) => json!({
                        "value": if base64 { STANDARD.encode(&value) } else { String::from_utf8_lossy(&value).into_owned() },
                        "metadata": parse_metadata(metadata),
                        "expires_at": expires_at,
                    }),
                })
            }
            "kv.put" => {
                let raw = text(args, "value").unwrap_or_default();
                let value = if base64 {
                    STANDARD.decode(raw).map_err(|_| {
                        HostError::new(
                            ErrorKind::MalformedCall,
                            "Invalid call to kv.put at args.value.",
                        )
                    })?
                } else {
                    raw.as_bytes().to_vec()
                };
                if value.len() > limits::KV_VALUE_BYTES {
                    return Err(HostError::new(
                        ErrorKind::TooLarge,
                        format!("A kv value holds at most {} bytes.", limits::KV_VALUE_BYTES),
                    ));
                }
                let expires = match args.get("ttl_seconds").and_then(Value::as_i64) {
                    Some(ttl) => add_seconds(now, ttl),
                    None => text(args, "expires_at").map(str::to_owned),
                };
                self.conn
                    .execute(
                        "INSERT OR REPLACE INTO kv (resource, key, value, metadata, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![resource, key, value, metadata_json(args.get("metadata")), expires],
                    )
                    .map_err(|e| store_error(&e))?;
                // What expired is no longer read; it goes a little at a time, with the writes.
                self.conn
                    .execute(
                        "DELETE FROM kv WHERE rowid IN (SELECT rowid FROM kv WHERE expires_at <= ?1 ORDER BY expires_at LIMIT 20)",
                        params![now],
                    )
                    .map_err(|e| store_error(&e))?;
                Ok(json!({}))
            }
            "kv.delete" => {
                let deleted = self
                    .conn
                    .execute(
                        "DELETE FROM kv WHERE resource = ?1 AND key = ?2",
                        params![resource, key],
                    )
                    .map_err(|e| store_error(&e))?;
                Ok(json!({ "deleted": deleted > 0 }))
            }
            _ => self.kv_list(resource, args, now),
        }
    }

    fn kv_list(&self, resource: &str, args: &Value, now: &str) -> OpResult {
        let prefix = text(args, "prefix").unwrap_or_default();
        let after = decode_cursor(args);
        let limit = limit(args);
        let mut statement = self
            .conn
            .prepare(
                "SELECT key, metadata, expires_at FROM kv WHERE resource = ?1 AND substr(key, 1, length(?2)) = ?2 AND (expires_at IS NULL OR expires_at > ?3) AND (?4 IS NULL OR key > ?4) ORDER BY key LIMIT ?5",
            )
            .map_err(|e| store_error(&e))?;
        let fetch = i64::try_from(limit + 1).unwrap_or(i64::MAX);
        let rows: Vec<(String, Option<String>, Option<String>)> = statement
            .query_map(params![resource, prefix, now, after, fetch], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .and_then(Iterator::collect)
            .map_err(|e| store_error(&e))?;
        let more = rows.len() > limit;
        let page: Vec<_> = rows.into_iter().take(limit).collect();
        let cursor = if more {
            page.last()
                .map(|(k, _, _)| URL_SAFE_NO_PAD.encode(k.as_bytes()))
        } else {
            None
        };
        let keys: Vec<Value> = page
            .into_iter()
            .map(|(key, metadata, expires_at)| {
                json!({ "key": key, "metadata": parse_metadata(metadata), "expires_at": expires_at })
            })
            .collect();
        Ok(json!({ "keys": keys, "cursor": cursor }))
    }

    pub fn blob(&self, op: &str, resource: &str, args: &Value, now: &str, max: usize) -> OpResult {
        let key = text(args, "key").unwrap_or_default();
        match op {
            "blob.head" => Ok(json!({ "object": self.describe(resource, key)? })),
            "blob.get" => {
                let Some(mut file) = self.read(resource, key)? else {
                    return Ok(json!({ "object": null, "body": null }));
                };
                let asked = |name: &str| {
                    args.get("range")
                        .and_then(|r| r.get(name))
                        .and_then(Value::as_u64)
                };
                let offset = asked("offset").unwrap_or(0).min(file.size);
                let length = (file.size - offset).min(asked("length").unwrap_or(u64::MAX));
                let length = usize::try_from(length)
                    .ok()
                    .filter(|length| *length <= max)
                    .ok_or_else(|| {
                        HostError::new(
                            ErrorKind::TooLarge,
                            format!("A read answers at most {max} bytes: ask for a range, or hand out an address (blob.url)."),
                        )
                    })?;
                let body = file.read(offset, length).map_err(|e| disk_error(&e))?;
                Ok(json!({ "object": file.object, "body": STANDARD.encode(body) }))
            }
            "blob.put" => {
                let body = STANDARD
                    .decode(text(args, "body").unwrap_or_default())
                    .map_err(|_| {
                        HostError::new(
                            ErrorKind::MalformedCall,
                            "Invalid call to blob.put at args.body.",
                        )
                    })?;
                if body.len() > max {
                    return Err(HostError::new(
                        ErrorKind::TooLarge,
                        "Send a file this large in parts (blob.upload), or hand out an address (blob.url).",
                    ));
                }
                let mut incoming = self.disk.create().map_err(|e| disk_error(&e))?;
                incoming.write(&body).map_err(|e| disk_error(&e))?;
                self.keep(
                    incoming,
                    &NewFile {
                        resource,
                        key,
                        content_type: text(args, "content_type"),
                        metadata: args.get("metadata"),
                        if_match: text(args, "if_match"),
                        only_new: text(args, "if_none_match") == Some("*"),
                    },
                    now,
                )
            }
            "blob.delete" => {
                let keys = args
                    .get("keys")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut deleted = 0_usize;
                for k in keys.iter().filter_map(Value::as_str) {
                    let file: Option<Option<String>> = self
                        .conn
                        .query_row(
                            "DELETE FROM blob WHERE resource = ?1 AND key = ?2 RETURNING file",
                            params![resource, k],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(|e| store_error(&e))?;
                    deleted += usize::from(file.is_some());
                    if let Some(file) = file.flatten() {
                        self.disk.remove(&file);
                    }
                }
                Ok(json!({ "deleted": deleted }))
            }
            _ => self.blob_list(resource, args),
        }
    }

    /// Keeps a received file under its key, in place of the one there.
    pub(crate) fn keep(&self, incoming: Incoming, new: &NewFile<'_>, now: &str) -> OpResult {
        let NewFile { resource, key, .. } = *new;
        let etag = incoming.seal().map_err(|e| disk_error(&e))?;
        let current = self.describe(resource, key)?;
        if new.only_new && current.is_some() {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!("The blob `{key}` already exists."),
            ));
        }
        if let Some(expected) = new.if_match
            && current.as_ref().and_then(|o| text(o, "etag")) != Some(expected)
        {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!("The blob `{key}` does not have the etag given in if_match."),
            ));
        }
        let old = self.set_blob(
            resource,
            key,
            incoming.name(),
            incoming.size(),
            new.content_type,
            &metadata_json(new.metadata).unwrap_or_else(|| "{}".into()),
            now,
            &etag,
        )?;
        incoming.keep();
        if let Some(old) = old {
            self.disk.remove(&old);
        }
        Ok(json!({ "object": self.describe(resource, key)? }))
    }

    /// Makes `key` name the file `file` of the folder; returns the one it named before.
    #[expect(
        clippy::too_many_arguments,
        reason = "the columns of a row, from a file received whole or in parts"
    )]
    pub(crate) fn set_blob(
        &self,
        resource: &str,
        key: &str,
        file: &str,
        size: u64,
        content_type: Option<&str>,
        metadata: &str,
        now: &str,
        etag: &str,
    ) -> Result<Option<String>, HostError> {
        let old: Option<Option<String>> = self
            .conn
            .query_row(
                "SELECT file FROM blob WHERE resource = ?1 AND key = ?2",
                params![resource, key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_error(&e))?;
        self.conn
            .execute(
                "INSERT OR REPLACE INTO blob (resource, key, body, file, size, content_type, metadata, uploaded_at, etag) VALUES (?1, ?2, x'', ?3, ?4, ?5, ?6, ?7, ?8)",
                params![resource, key, file, size, content_type, metadata, now, etag],
            )
            .map_err(|e| store_error(&e))?;
        Ok(old.flatten())
    }

    /// A blob's description.
    pub fn describe(&self, resource: &str, key: &str) -> Result<Option<Value>, HostError> {
        self.conn
            .query_row(
                "SELECT coalesce(size, length(body)), content_type, metadata, uploaded_at, etag FROM blob WHERE resource = ?1 AND key = ?2",
                params![resource, key],
                |row| Ok(object_json(key, row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    /// A blob, open for reading.
    pub fn read(&self, resource: &str, key: &str) -> Result<Option<StoredFile>, HostError> {
        let Some(object) = self.describe(resource, key)? else {
            return Ok(None);
        };
        let (file, body): (Option<String>, Vec<u8>) = self
            .conn
            .query_row(
                "SELECT file, body FROM blob WHERE resource = ?1 AND key = ?2",
                params![resource, key],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| store_error(&e))?;
        let content = match file {
            None => Content::Row(body),
            Some(name) => std::fs::File::open(self.disk.path(&name))
                .map(Content::Disk)
                .map_err(|e| disk_error(&e))?,
        };
        Ok(Some(StoredFile {
            size: object.get("size").and_then(Value::as_u64).unwrap_or(0),
            object,
            content,
        }))
    }

    fn blob_list(&self, resource: &str, args: &Value) -> OpResult {
        let prefix = text(args, "prefix").unwrap_or_default();
        let delimiter = text(args, "delimiter").filter(|d| !d.is_empty());
        let after = decode_cursor(args);
        let limit = limit(args);
        let mut statement = self
            .conn
            .prepare(
                "SELECT key, coalesce(size, length(body)), content_type, metadata, uploaded_at, etag FROM blob WHERE resource = ?1 AND substr(key, 1, length(?2)) = ?2 AND (?3 IS NULL OR key > ?3) ORDER BY key",
            )
            .map_err(|e| store_error(&e))?;
        let rows: Vec<(String, Value)> = statement
            .query_map(params![resource, prefix, after], |row| {
                let key: String = row.get(0)?;
                let object = object_json(
                    &key,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                );
                Ok((key, object))
            })
            .and_then(Iterator::collect)
            .map_err(|e| store_error(&e))?;
        let mut objects = Vec::new();
        let mut prefixes: Vec<String> = Vec::new();
        let mut last: Option<String> = None;
        let mut more = false;
        for (key, object) in rows {
            if objects.len() + prefixes.len() >= limit {
                more = true;
                break;
            }
            let rest = key.get(prefix.len()..).unwrap_or_default();
            match delimiter.and_then(|d| rest.find(d).map(|cut| (d, cut))) {
                Some((d, cut)) => {
                    let common =
                        format!("{prefix}{}", rest.get(..cut + d.len()).unwrap_or_default());
                    if !prefixes.contains(&common) {
                        prefixes.push(common);
                    }
                }
                None => objects.push(object),
            }
            last = Some(key);
        }
        let cursor = if more {
            last.map(|k| URL_SAFE_NO_PAD.encode(k.as_bytes()))
        } else {
            None
        };
        Ok(json!({ "objects": objects, "prefixes": prefixes, "cursor": cursor }))
    }
}

fn object_json(
    key: &str,
    size: u64,
    content_type: Option<String>,
    metadata: String,
    uploaded_at: String,
    etag: String,
) -> Value {
    let metadata =
        serde_json::from_str::<Value>(&metadata).unwrap_or_else(|_| Value::Object(Map::new()));
    json!({
        "key": key,
        "size": size,
        "etag": etag,
        "content_type": content_type,
        "uploaded_at": uploaded_at,
        "metadata": metadata,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_audit_log_is_cut_as_with_host_core() {
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/audit/cut.json");
        let case: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        let store = Store::memory().unwrap();
        for event in case["log"].as_array().unwrap() {
            let row = params![
                event["seq"].as_i64(),
                event.to_string(),
                event["hash"].as_str()
            ];
            let sql = "INSERT INTO audit (seq, event, hash) VALUES (?1, ?2, ?3)";
            store.conn.execute(sql, row).unwrap();
        }
        for step in case["steps"].as_array().unwrap() {
            let days = u32::try_from(step["days"].as_u64().unwrap()).unwrap();
            let count = step["count"].as_bool().unwrap();
            let gone = store.cut_audit(days, step["now"].as_str().unwrap(), count);
            assert_eq!(Some(gone.unwrap()), step["gives"].as_i64(), "{step}");
            assert!(audit::verify(&store.audit_events().unwrap()), "{step}");
        }
        let left = store.audit_events().unwrap();
        let expected: Vec<_> = case["left"]
            .as_array()
            .unwrap()
            .iter()
            .cloned()
            .map(AuditEvent)
            .collect();
        assert_eq!(left, expected);
        // What the host did not cut itself still shows.
        assert!(!audit::verify(left.get(1..).unwrap()));
    }

    #[test]
    fn expired_keys_go_for_good_as_others_are_written() {
        let store = Store::memory().unwrap();
        let put = |key: &str, ttl: Option<i64>, now: &str| {
            let mut args = json!({ "key": key, "value": "v", "encoding": "utf8" });
            if let (Some(ttl), Some(map)) = (ttl, args.as_object_mut()) {
                map.insert("ttl_seconds".into(), json!(ttl));
            }
            store.kv("kv.put", "cache", &args, now).unwrap();
        };
        put("forever", None, "2027-01-10T10:00:00Z");
        put("minute", Some(60), "2027-01-10T10:00:00Z");
        put("hour", Some(3600), "2027-01-10T10:00:00Z");
        put("new", None, "2027-01-10T10:01:00Z");
        let mut keys = store
            .conn
            .prepare("SELECT key FROM kv ORDER BY key")
            .unwrap();
        let kept: Vec<String> = keys
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(kept, ["forever", "hour", "new"]);
    }
}
