//! The mail of a self-hosted server: a queue on disk, sent over SMTP by the operator's provider.
//!
//! - A mail is written to `<state>/mail.sqlite` before the app (or the sign-in) gets its answer:
//!   a crash, a restart or a provider that is down loses nothing.
//! - A failure that may pass (no connection, a 4xx answer) is tried again, later and later, for
//!   about two days. A refusal for good (5xx) is not: it shows in `stackforge host status`.
//! - A sign-in code is worth nothing after ten minutes: its mail is dropped then.
//! - Once a mail is sent or given up, its content is erased; who, when and the outcome stay 30
//!   days.
//!
//! A mail may leave twice when the server dies between the provider's answer and its own note:
//! it keeps its `Message-ID`, which most readers show once.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Certificate, Tls, TlsParameters};
use lettre::transport::smtp::extension::ClientId;
use lettre::{Address, SmtpTransport, Transport as _};
use rusqlite::{Connection, OptionalExtension as _, params};
use sf_host::{CapturedMail, MailNews};
use tokio::sync::Notify;

use crate::sign_in::SIGN_IN_LABEL;

const DB_FILE: &str = "mail.sqlite";
/// The waits before each new try: a mail is given up after the last one, two days in all.
const RETRIES: [i64; 9] = [30, 120, 600, 1_800, 3_600, 10_800, 21_600, 43_200, 86_400];
/// How long the trace of a mail that left (or was given up) is kept.
const TRACE_SECONDS: i64 = 30 * 86_400;
/// How long one exchange with the provider may take.
const TIMEOUT: Duration = Duration::from_secs(30);

/// How the connection to the provider is protected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Security {
    /// TLS from the first byte (port 465).
    Tls,
    /// A plain connection that must switch to TLS before anything is said (port 587).
    #[default]
    StartTls,
    /// Nothing: a relay on the same machine only.
    None,
}

/// The operator's mail provider.
#[derive(Clone)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub security: Security,
    pub user: Option<String>,
    pub password: Option<String>,
    /// The address every mail comes from (`apps@acme.com`): apps choose the name shown only.
    pub from: String,
    /// A certificate authority to believe beside the system's, as a PEM file.
    pub ca: Option<PathBuf>,
}

impl std::fmt::Debug for SmtpConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SmtpConfig")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("security", &self.security)
            .field("from", &self.from)
            .finish_non_exhaustive()
    }
}

/// Why the mail of the server does not work.
#[derive(Debug, thiserror::Error)]
pub enum MailError {
    #[error("`{0}` is not a mail address")]
    Address(String),
    #[error("the mail queue failed: {0}")]
    Store(#[from] rusqlite::Error),
    #[error("cannot read {path}: {source}")]
    Ca {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("the mail server's settings are not valid: {0}")]
    Settings(String),
    #[error("mail is sent in clear to `{0}`: only a relay on this machine may be")]
    Clear(String),
}

/// What the queue did, for the server's logs: never the content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MailEvent {
    Sent {
        id: String,
        app: String,
    },
    /// It will be tried again.
    Delayed {
        id: String,
        app: String,
        error: String,
        attempts: u32,
    },
    /// Given up: refused for good, or too late.
    Failed {
        id: String,
        app: String,
        error: String,
    },
    /// A mail came for an app, which keeps it.
    Received {
        app: String,
    },
    /// One came that the app does not take, or not now.
    Refused {
        app: String,
        reason: String,
    },
}

/// An address the apps no longer write to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blocked {
    pub email: String,
    /// `bounced`: it does not exist; `complained`: its owner reported a mail as spam.
    pub why: String,
    pub reason: Option<String>,
    /// The app whose mail came back.
    pub app: String,
    /// Seconds since the epoch.
    pub at: i64,
}

/// Why a mail does not leave for a blocked address.
const BLOCKED: &str = "This address refused a mail before, or its owner reported one as spam.";

/// The statuses an app reads (`email.get`), as the queue writes them down.
const STATUSES: [&str; 6] = [
    "sent",
    "delayed",
    "failed",
    "blocked",
    "bounced",
    "complained",
];

/// Whether a refusal says that the address itself does not exist: 5.1.0 to 5.1.6 and 5.1.10 of
/// RFC 3463 and RFC 7505 speak of the recipient, 5.1.7 and 5.1.8 of the sender.
fn no_such_address(error: &str) -> bool {
    error
        .split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .filter_map(|word| word.trim_end_matches('.').strip_prefix("5.1."))
        .any(|detail| matches!(detail, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "10"))
}

/// The queue at one moment, for the metrics and `host status`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MailStats {
    pub waiting: u64,
    pub sent: u64,
    pub failed: u64,
    /// The last error met, sent or not since.
    pub last_error: Option<String>,
}

/// The queue of a server.
pub struct MailQueue {
    db: Mutex<Connection>,
    transport: SmtpTransport,
    from: String,
    wake: Notify,
}

fn transport(config: &SmtpConfig, hello: &str) -> Result<SmtpTransport, MailError> {
    let settings = |e: lettre::transport::smtp::Error| MailError::Settings(e.to_string());
    let tls = || -> Result<TlsParameters, MailError> {
        let mut builder = TlsParameters::builder(config.host.clone());
        if let Some(path) = &config.ca {
            let pem = std::fs::read(path).map_err(|source| MailError::Ca {
                path: path.clone(),
                source,
            })?;
            builder = builder.add_root_certificate(Certificate::from_pem(&pem).map_err(settings)?);
        }
        builder.build().map_err(settings)
    };
    let security = match config.security {
        Security::Tls => Tls::Wrapper(tls()?),
        Security::StartTls => Tls::Required(tls()?),
        Security::None => {
            let local = config.host == "localhost"
                || config
                    .host
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback());
            if !local {
                return Err(MailError::Clear(config.host.clone()));
            }
            Tls::None
        }
    };
    let mut builder = SmtpTransport::builder_dangerous(config.host.clone())
        .port(config.port)
        .tls(security)
        .timeout(Some(TIMEOUT))
        .hello_name(ClientId::Domain(hello.to_owned()));
    if let (Some(user), Some(password)) = (&config.user, &config.password) {
        builder = builder.credentials(Credentials::new(user.clone(), password.clone()));
    }
    Ok(builder.build())
}

/// Seconds since the epoch, as the queue counts time.
fn now() -> i64 {
    crate::sign_in::now()
}

fn blocked_in(db: &Connection, search: &str, limit: usize) -> Result<Vec<Blocked>, MailError> {
    let limit = i64::try_from(limit).unwrap_or(i64::MAX);
    let found = db
        .prepare(
            "SELECT email, why, reason, app, at FROM blocked WHERE instr(email, ?1) > 0
             ORDER BY at DESC, email LIMIT ?2",
        )?
        .query_map(params![search.to_lowercase(), limit], |r| {
            Ok(Blocked {
                email: r.get(0)?,
                why: r.get(1)?,
                reason: r.get(2)?,
                app: r.get(3)?,
                at: r.get(4)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(found)
}

fn unblock_in(db: &Connection, email: &str) -> Result<bool, MailError> {
    let email = email.to_lowercase();
    Ok(db.execute("DELETE FROM blocked WHERE email = ?1", params![email])? > 0)
}

/// The queue of the server whose state is in `state_dir`, which may be running; `None` when it
/// never sent a mail.
fn existing(state_dir: &Path) -> Result<Option<Connection>, MailError> {
    let file = state_dir.join(DB_FILE);
    if !file.is_file() {
        return Ok(None);
    }
    let db = Connection::open(file)?;
    db.busy_timeout(Duration::from_secs(5))?;
    Ok(Some(db))
}

/// The addresses the apps of a server no longer write to, latest first.
///
/// # Errors
/// When its queue cannot be read.
pub fn read_blocked(
    state_dir: &Path,
    search: &str,
    limit: usize,
) -> Result<Vec<Blocked>, MailError> {
    existing(state_dir)?.map_or_else(|| Ok(Vec::new()), |db| blocked_in(&db, search, limit))
}

/// Lets the apps of a server write to an address again; false when it was not blocked.
///
/// # Errors
/// When its queue cannot be written.
pub fn unblock(state_dir: &Path, email: &str) -> Result<bool, MailError> {
    existing(state_dir)?.map_or(Ok(false), |db| unblock_in(&db, email))
}

impl MailQueue {
    /// Opens `<state>/mail.sqlite`. `hello` is the name the server gives itself to the provider.
    ///
    /// # Errors
    /// When an address or the settings are not valid, or the queue cannot be opened.
    pub fn open(state_dir: &Path, config: &SmtpConfig, hello: &str) -> Result<Self, MailError> {
        if config.from.parse::<Address>().is_err() {
            return Err(MailError::Address(config.from.clone()));
        }
        let transport = transport(config, hello)?;
        let db = Connection::open(state_dir.join(DB_FILE))?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA secure_delete = ON;
             CREATE TABLE IF NOT EXISTS mail (
               id TEXT PRIMARY KEY, app TEXT NOT NULL, at INTEGER NOT NULL,
               recipients TEXT NOT NULL, eml BLOB,
               state TEXT NOT NULL DEFAULT 'waiting',
               attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL,
               expires INTEGER, error TEXT, done_at INTEGER);
             CREATE INDEX IF NOT EXISTS mail_next ON mail (state, next_at);
             CREATE TABLE IF NOT EXISTS quiet (
               app TEXT PRIMARY KEY, digest TEXT NOT NULL, forgeron INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS news (
               seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, app TEXT NOT NULL,
               mail TEXT NOT NULL, status TEXT NOT NULL, email TEXT, reason TEXT);
             CREATE TABLE IF NOT EXISTS blocked (
               email TEXT PRIMARY KEY, why TEXT NOT NULL, reason TEXT, app TEXT NOT NULL,
               at INTEGER NOT NULL);",
        )?;
        // A queue of before the apps could follow their mails has no such column.
        if db
            .prepare("SELECT 1 FROM pragma_table_info('mail') WHERE name = 'app_id'")?
            .query([])?
            .next()?
            .is_none()
        {
            db.execute_batch("ALTER TABLE mail ADD COLUMN app_id TEXT NOT NULL DEFAULT ''")?;
        }
        Ok(Self {
            db: Mutex::new(db),
            transport,
            from: config.from.clone(),
            wake: Notify::new(),
        })
    }

    fn db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The address mails come from.
    #[must_use]
    pub fn from(&self) -> &str {
        &self.from
    }

    /// Says hello to the provider and signs in, without sending anything.
    ///
    /// # Errors
    /// What the provider or the network answered.
    pub fn check(&self) -> Result<(), String> {
        match self.transport.test_connection() {
            Ok(true) => Ok(()),
            Ok(false) => Err("the mail server did not answer".to_owned()),
            Err(e) => Err(describe(&e)),
        }
    }

    /// Keeps a mail of `app` until it is sent. `ttl` drops it when it is worth nothing after
    /// some seconds (a sign-in code).
    ///
    /// # Errors
    /// When an address is not valid or the queue cannot be written.
    pub fn push(&self, app: &str, mail: &CapturedMail, ttl: Option<i64>) -> Result<(), MailError> {
        let mut recipients: Vec<&str> = Vec::new();
        for mailbox in mail.to.iter().chain(&mail.cc).chain(&mail.bcc) {
            if mailbox.email.parse::<Address>().is_err() {
                return Err(MailError::Address(mailbox.email.clone()));
            }
            if !recipients.contains(&mailbox.email.as_str()) {
                recipients.push(&mailbox.email);
            }
        }
        let mut sent = mail.clone();
        // Who is in blind copy is told to the provider only.
        sent.bcc.clear();
        // The provider sends for the server's address alone. A mail from a box of the app says
        // instead where its answers go.
        if app != SIGN_IN_LABEL && sent.from.email != self.from {
            let from = std::mem::replace(&mut sent.from.email, self.from.clone());
            sent.reply_to.get_or_insert(sf_host::Mailbox {
                email: from,
                name: None,
            });
        }
        // An app counts its mails from one, and from one again when it is installed anew: its
        // name and the time make the id the server's own.
        let moment: String = mail
            .at
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .collect();
        let id = format!("{app}.{}.{moment}", mail.message_id);
        sent.message_id.clone_from(&id);
        let at = now();
        self.db().execute(
            "INSERT OR IGNORE INTO mail (id, app, at, recipients, eml, next_at, expires, app_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?3, ?6, ?7)",
            params![
                id,
                app,
                at,
                serde_json::to_string(&recipients).unwrap_or_default(),
                sent.to_eml().into_bytes(),
                ttl.map(|t| at.saturating_add(t)),
                mail.message_id,
            ],
        )?;
        self.wake.notify_one();
        Ok(())
    }

    /// Says whether `app`, whose live version is `digest`, is paused: its mails then wait, and
    /// leave once it runs again. Those of a version that Forgeron stopped do not leave because
    /// another one took its place: an admin looks at them first ([`MailQueue::settle_held`]).
    ///
    /// # Errors
    /// When the store fails.
    pub(crate) fn pause(
        &self,
        app: &str,
        digest: &str,
        paused_by_forgeron: Option<bool>,
    ) -> Result<(), MailError> {
        let mut db = self.db();
        let tx = db.transaction()?;
        tx.execute(
            "UPDATE mail SET state = 'held' WHERE app = ?1 AND state = 'waiting'
               AND EXISTS (SELECT 1 FROM quiet WHERE app = ?1 AND forgeron = 1 AND digest <> ?2)",
            params![app, digest],
        )?;
        match paused_by_forgeron {
            Some(forgeron) => tx.execute(
                "INSERT OR REPLACE INTO quiet (app, digest, forgeron) VALUES (?1, ?2, ?3)",
                params![app, digest, forgeron],
            )?,
            None => tx.execute("DELETE FROM quiet WHERE app = ?1", params![app])?,
        };
        tx.commit()?;
        drop(db);
        self.wake.notify_one();
        Ok(())
    }

    /// How many mails of `app` wait for an admin.
    ///
    /// # Errors
    /// When the store fails.
    pub(crate) fn held(&self, app: &str) -> Result<u64, MailError> {
        Ok(self.db().query_row(
            "SELECT count(*) FROM mail WHERE app = ?1 AND state = 'held'",
            params![app],
            |r| r.get::<_, i64>(0).map(|n| u64::try_from(n).unwrap_or(0)),
        )?)
    }

    /// The held mails of `app` leave now (`send`), or never do: the ids the app knows them by.
    ///
    /// # Errors
    /// When the store fails.
    pub(crate) fn settle_held(&self, app: &str, send: bool) -> Result<Vec<String>, MailError> {
        let db = self.db();
        let sql = if send {
            "UPDATE mail SET state = 'waiting', next_at = ?2
             WHERE app = ?1 AND state = 'held' RETURNING app_id"
        } else {
            "UPDATE mail SET state = 'failed', error = 'an admin dropped it', eml = NULL,
               done_at = ?2 WHERE app = ?1 AND state = 'held' RETURNING app_id"
        };
        let at = now();
        let ids: Vec<String> = db
            .prepare(sql)?
            .query_map(params![app, at], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        if !send {
            // The app reads what became of its mail (`email.get`) once it runs.
            for id in &ids {
                insert_news(&db, (app, id), "failed", None, Some("dropped"), at)?;
            }
        }
        drop(db);
        self.wake.notify_one();
        Ok(ids)
    }

    /// `app` left the server: what waited because of a pause never leaves.
    ///
    /// # Errors
    /// When the store fails.
    pub(crate) fn forget_pause(&self, app: &str) -> Result<(), MailError> {
        self.db().execute(
            "UPDATE mail SET state = 'failed', error = 'its app left the server', eml = NULL,
               done_at = ?2
             WHERE app = ?1 AND (state = 'held' OR (state = 'waiting'
               AND EXISTS (SELECT 1 FROM quiet WHERE app = ?1)))",
            params![app, now()],
        )?;
        self.db()
            .execute("DELETE FROM quiet WHERE app = ?1", params![app])?;
        Ok(())
    }

    /// The queue at this moment.
    ///
    /// # Errors
    /// When the store fails.
    pub fn stats(&self) -> Result<MailStats, MailError> {
        let db = self.db();
        let count = |state: &str| -> Result<u64, rusqlite::Error> {
            db.query_row(
                "SELECT count(*) FROM mail WHERE state = ?1",
                params![state],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| u64::try_from(n).unwrap_or(0))
        };
        Ok(MailStats {
            waiting: count("waiting")?,
            sent: count("sent")?,
            failed: count("failed")?,
            last_error: db
                .query_row(
                    "SELECT error FROM mail WHERE error IS NOT NULL ORDER BY at DESC LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()?,
        })
    }

    /// Sends what is due at `now`; gives back what happened. Blocks on the network.
    fn send_due(&self, now: i64) -> Result<Vec<MailEvent>, MailError> {
        type Due = (String, String, String, Vec<u8>, u32, Option<i64>, String);
        let due: Vec<Due> = {
            let db = self.db();
            let mut statement = db.prepare(
                "SELECT id, app, recipients, eml, attempts, expires, app_id FROM mail
                 WHERE state = 'waiting' AND next_at <= ?1 AND eml IS NOT NULL
                   AND app NOT IN (SELECT app FROM quiet)
                 ORDER BY next_at LIMIT 20",
            )?;
            let rows = statement.query_map(params![now], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            })?;
            rows.collect::<Result<_, _>>()?
        };
        let mut events = Vec::new();
        for (id, app, recipients, eml, attempts, expires, mail) in due {
            let of = (app.as_str(), mail.as_str());
            if expires.is_some_and(|e| e <= now) {
                let error = "it could not be sent before it expired".to_owned();
                self.finish(&id, of, "failed", Some(&error), now)?;
                events.push(MailEvent::Failed { id, app, error });
                continue;
            }
            // A sign-in code goes to whoever asks for it: the list is the apps' alone.
            let recipients = if app == SIGN_IN_LABEL {
                recipients
            } else {
                match self.allowed(of, &recipients, now)? {
                    Some(left) => left,
                    None => {
                        self.finish(&id, of, "failed", Some(BLOCKED), now)?;
                        let error = BLOCKED.to_owned();
                        events.push(MailEvent::Failed { id, app, error });
                        continue;
                    }
                }
            };
            // Told before it leaves: a disk that can no longer be written stops the mail, where
            // it would else leave again at every turn.
            let wait = RETRIES.get(attempts as usize).copied();
            self.db().execute(
                "UPDATE mail SET attempts = attempts + 1, next_at = ?2 WHERE id = ?1",
                params![id, now.saturating_add(wait.unwrap_or(86_400))],
            )?;
            // The lock is not held while the provider answers: apps keep queueing.
            match self.send(&recipients, &eml) {
                Ok(()) => {
                    self.finish(&id, of, "sent", None, now)?;
                    events.push(MailEvent::Sent { id, app });
                }
                Err((error, for_good)) => {
                    match wait.filter(|_| !for_good) {
                        Some(wait) => {
                            // A mail that expires is tried until then, not once more after it.
                            let next = now.saturating_add(wait);
                            let next = expires.map_or(next, |e| next.min(e));
                            self.db().execute(
                                "UPDATE mail SET next_at = ?2, error = ?3 WHERE id = ?1",
                                params![id, next, error],
                            )?;
                            self.keep_news(of, "delayed", None, Some(&error), now)?;
                            events.push(MailEvent::Delayed {
                                id,
                                app,
                                error,
                                attempts: attempts.saturating_add(1),
                            });
                        }
                        None => {
                            let to: Vec<String> =
                                serde_json::from_str(&recipients).unwrap_or_default();
                            // Of several recipients, the answer does not say which one it is.
                            if let ([email], true) = (to.as_slice(), no_such_address(&error)) {
                                self.returned(of, email, "bounced", Some(&error), now)?;
                            }
                            self.finish(&id, of, "failed", Some(&error), now)?;
                            events.push(MailEvent::Failed { id, app, error });
                        }
                    }
                }
            }
        }
        Ok(events)
    }

    /// One mail to the provider; the error says whether trying again is useless.
    fn send(&self, recipients: &str, eml: &[u8]) -> Result<(), (String, bool)> {
        let useless = |e: &dyn std::fmt::Display| (e.to_string(), true);
        let to: Vec<String> = serde_json::from_str(recipients).map_err(|e| useless(&e))?;
        let to: Vec<Address> = to
            .iter()
            .map(|a| a.parse::<Address>())
            .collect::<Result<_, _>>()
            .map_err(|e| useless(&e))?;
        let from = self.from.parse::<Address>().map_err(|e| useless(&e))?;
        let envelope = lettre::address::Envelope::new(Some(from), to).map_err(|e| useless(&e))?;
        self.transport
            .send_raw(&envelope, eml)
            .map(|_| ())
            .map_err(|e| {
                // A refused password is the operator's to fix: the mail waits for it.
                let auth = e
                    .status()
                    .is_some_and(|code| matches!(u16::from(code), 530 | 534 | 535 | 538));
                (describe(&e), e.is_permanent() && !auth)
            })
    }

    /// The recipients of a mail the apps may still write to, `None` when there is none left; the
    /// app is told of the others.
    fn allowed(
        &self,
        of: (&str, &str),
        recipients: &str,
        now: i64,
    ) -> Result<Option<String>, MailError> {
        let to: Vec<String> = serde_json::from_str(recipients).unwrap_or_default();
        let mut left = Vec::new();
        for email in to {
            let blocked = self
                .db()
                .prepare("SELECT 1 FROM blocked WHERE email = ?1")?
                .exists(params![email.to_lowercase()])?;
            if blocked {
                self.keep_news(of, "blocked", Some(&email), Some(BLOCKED), now)?;
            } else {
                left.push(email);
            }
        }
        // An address no longer readable is for `send` to refuse.
        Ok((!left.is_empty()).then(|| serde_json::to_string(&left).unwrap_or_default()))
    }

    /// Ends a mail: its content is erased, and its app is to be told.
    fn finish(
        &self,
        id: &str,
        of: (&str, &str),
        state: &str,
        error: Option<&str>,
        now: i64,
    ) -> Result<(), rusqlite::Error> {
        let mut db = self.db();
        let both = db.transaction()?;
        both.execute(
            "UPDATE mail SET state = ?2, error = ?3, eml = NULL, done_at = ?4 WHERE id = ?1",
            params![id, state, error, now],
        )?;
        insert_news(&both, of, state, None, error, now)?;
        both.commit()
    }

    /// Keeps what became of the mail `of` (its app, its id there) until the app knows it.
    fn keep_news(
        &self,
        of: (&str, &str),
        status: &str,
        email: Option<&str>,
        reason: Option<&str>,
        now: i64,
    ) -> Result<(), rusqlite::Error> {
        insert_news(&self.db(), of, status, email, reason, now)
    }

    /// A mail came back from `email` for good (`bounced`, `complained`): no app writes there
    /// again.
    fn returned(
        &self,
        of: (&str, &str),
        email: &str,
        why: &str,
        reason: Option<&str>,
        now: i64,
    ) -> Result<(), rusqlite::Error> {
        let mut db = self.db();
        let both = db.transaction()?;
        both.execute(
            "INSERT OR REPLACE INTO blocked (email, why, reason, app, at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![email.to_lowercase(), why, reason, of.0, now],
        )?;
        insert_news(&both, of, why, Some(email), reason, now)?;
        both.commit()
    }

    /// Hands over the news kept, in their order. `tell` gives back false when the app cannot
    /// take one now: it is handed over again at the next turn.
    fn tell(&self, tell: &impl Fn(&str, &str, &MailNews) -> bool) -> Result<(), MailError> {
        type News = (i64, String, String, String, Option<String>, Option<String>);
        let all: Vec<News> = self
            .db()
            .prepare(
                "SELECT seq, app, mail, status, email, reason FROM news ORDER BY seq LIMIT 200",
            )?
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })?
            .collect::<Result<_, _>>()?;
        for (seq, app, mail, status, email, reason) in all {
            let status = STATUSES.into_iter().find(|s| *s == status);
            let told = status.is_none_or(|status| {
                let news = MailNews {
                    status,
                    email,
                    reason,
                };
                tell(&app, &mail, &news)
            });
            if told {
                self.db()
                    .execute("DELETE FROM news WHERE seq = ?1", params![seq])?;
            }
        }
        Ok(())
    }

    /// The addresses no app writes to any more, latest first; `search`: that hold this text.
    ///
    /// # Errors
    /// When the store fails.
    pub(crate) fn blocked(&self, search: &str, limit: usize) -> Result<Vec<Blocked>, MailError> {
        blocked_in(&self.db(), search, limit)
    }

    /// Lets the apps write to an address again; false when it was not blocked.
    ///
    /// # Errors
    /// When the store fails.
    pub(crate) fn unblock(&self, email: &str) -> Result<bool, MailError> {
        unblock_in(&self.db(), email)
    }

    /// Sends the queue until the task is aborted: at once when a mail arrives, else when the
    /// next one is due.
    ///
    /// `on_news` tells an app what became of one of its mails (its label, the mail's id there);
    /// false: not now, tell it again.
    pub(crate) async fn run(
        self: Arc<Self>,
        on_event: impl Fn(MailEvent) + Send + 'static,
        on_news: impl Fn(&str, &str, &MailNews) -> bool + Send + Sync + 'static,
    ) {
        let on_news = Arc::new(on_news);
        loop {
            let (queue, on_news) = (Arc::clone(&self), Arc::clone(&on_news));
            let done = tokio::task::spawn_blocking(move || {
                let at = now();
                queue.db().execute(
                    "DELETE FROM mail WHERE done_at IS NOT NULL AND done_at < ?1",
                    params![at.saturating_sub(TRACE_SECONDS)],
                )?;
                queue.db().execute(
                    "DELETE FROM news WHERE at < ?1",
                    params![at.saturating_sub(TRACE_SECONDS)],
                )?;
                let events = queue.send_due(at)?;
                queue.tell(&*on_news)?;
                let next: Option<i64> = queue.db().query_row(
                    "SELECT min(next_at) FROM mail
                     WHERE state = 'waiting' AND app NOT IN (SELECT app FROM quiet)",
                    [],
                    |r| r.get(0),
                )?;
                Ok::<_, MailError>((events, next))
            })
            .await;
            let next = match done {
                Ok(Ok((events, next))) => {
                    for event in events {
                        on_event(event);
                    }
                    next
                }
                // The disk is full or locked: looked at again in a minute.
                _ => None,
            };
            let wait = next.map_or(60, |n| n.saturating_sub(now()).clamp(0, 60));
            let wait = Duration::from_secs(u64::try_from(wait).unwrap_or(60));
            let _woken = tokio::time::timeout(wait, self.wake.notified()).await;
        }
    }
}

fn insert_news(
    db: &Connection,
    (app, mail): (&str, &str),
    status: &str,
    email: Option<&str>,
    reason: Option<&str>,
    now: i64,
) -> Result<(), rusqlite::Error> {
    // The mails of the sign-in have nobody to tell.
    if app == SIGN_IN_LABEL {
        return Ok(());
    }
    db.execute(
        "INSERT INTO news (at, app, mail, status, email, reason) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![now, app, mail, status, email, reason],
    )
    .map(drop)
}

/// An SMTP error with its cause: lettre's own text leaves the cause out.
fn describe(error: &lettre::transport::smtp::Error) -> String {
    let mut text = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        let cause_text = cause.to_string();
        if !text.contains(&cause_text) {
            text.push_str(": ");
            text.push_str(&cause_text);
        }
        source = cause.source();
    }
    text
}

/// The mails of one app of the server, as its host queues them.
pub(crate) struct AppMailer {
    pub app: String,
    pub queue: Arc<MailQueue>,
}

impl sf_host::Mailer for AppMailer {
    fn sender(&self) -> String {
        self.queue.from().to_owned()
    }

    fn queue(&self, mail: &CapturedMail) -> Result<(), String> {
        self.queue
            .push(&self.app, mail, None)
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead as _, BufReader, Write as _};
    use std::net::TcpListener;
    use std::sync::mpsc;

    use sf_core::host::Actor;
    use sf_host::Mailbox;

    use super::*;

    /// A mail provider that answers `RCPT TO` with each of `answers` in turn, and hands over what
    /// it accepted: the recipients, then the message.
    fn provider(answers: Vec<&'static str>) -> (u16, mpsc::Receiver<(Vec<String>, String)>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for answer in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
                stream.write_all(b"220 test\r\n").unwrap();
                let (mut to, mut data, mut reading) = (Vec::new(), String::new(), false);
                while let Some(Ok(line)) = lines.next() {
                    if reading {
                        if line == "." {
                            reading = false;
                            let _sent = tx.send((to.clone(), data.clone()));
                            stream.write_all(b"250 kept\r\n").unwrap();
                        } else {
                            data.push_str(&line);
                            data.push('\n');
                        }
                        continue;
                    }
                    let reply = if line.starts_with("EHLO") {
                        "250 test"
                    } else if let Some(rest) = line.strip_prefix("RCPT TO:") {
                        to.push(rest.to_owned());
                        answer
                    } else if line == "DATA" {
                        reading = true;
                        "354 go on"
                    } else if line == "QUIT" {
                        break;
                    } else {
                        "250 ok"
                    };
                    stream.write_all(reply.as_bytes()).unwrap();
                    stream.write_all(b"\r\n").unwrap();
                }
            }
        });
        (port, rx)
    }

    fn mail() -> CapturedMail {
        let mailbox = |email: &str| Mailbox {
            email: email.into(),
            name: None,
        };
        CapturedMail {
            message_id: "eml_0001".into(),
            at: "2026-12-24T09:00:00Z".into(),
            from: mailbox("apps@acme.test"),
            to: vec![mailbox("lea@acme.test")],
            cc: Vec::new(),
            bcc: vec![mailbox("hidden@acme.test")],
            reply_to: None,
            subject: "Hello".into(),
            text: Some("The code is 123456".into()),
            html: None,
            attachments: Vec::new(),
            tag: None,
            headers: Vec::new(),
            request_id: None,
            actor: Actor::None,
            path: None,
        }
    }

    fn queue(name: &str, port: u16) -> (PathBuf, MailQueue) {
        let dir = std::env::temp_dir().join(format!("sf-smtp-{name}-{}", std::process::id()));
        let _fresh = std::fs::remove_dir_all(&dir).is_ok();
        std::fs::create_dir_all(&dir).unwrap();
        let queue = MailQueue::open(&dir, &config(port), "acme.test").unwrap();
        (dir, queue)
    }

    fn config(port: u16) -> SmtpConfig {
        SmtpConfig {
            host: "127.0.0.1".into(),
            port,
            security: Security::None,
            user: None,
            password: None,
            from: "apps@acme.test".into(),
            ca: None,
        }
    }

    fn contents(queue: &MailQueue) -> i64 {
        queue
            .db()
            .query_row("SELECT count(eml) FROM mail", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn the_mails_of_a_paused_app_wait() {
        let (port, received) = provider(vec!["250 ok", "250 ok"]);
        let (dir, queue) = queue("paused", port);
        let (bad, safe) = ("sha256:bad", "sha256:safe");
        let is_sent =
            |events: Vec<MailEvent>| matches!(events.as_slice(), [MailEvent::Sent { .. }]);
        // Its owner's pause: they leave once it runs again.
        queue.push("notes", &mail(), None).unwrap();
        queue.pause("notes", bad, Some(false)).unwrap();
        assert!(queue.send_due(now()).unwrap().is_empty());
        queue.pause("notes", bad, None).unwrap();
        assert!(is_sent(queue.send_due(now()).unwrap()));
        // Forgeron's: another version in its place does not let them go, an admin does.
        let mut second = mail();
        second.message_id = "eml_0002".into();
        queue.push("notes", &second, None).unwrap();
        queue.pause("notes", bad, Some(true)).unwrap();
        queue.pause("notes", safe, None).unwrap();
        assert!(queue.send_due(now()).unwrap().is_empty());
        assert_eq!(queue.held("notes").unwrap(), 1);
        assert_eq!(queue.settle_held("notes", true).unwrap(), ["eml_0002"]);
        assert!(is_sent(queue.send_due(now()).unwrap()));
        assert_eq!(received.iter().take(2).count(), 2);
        let _cleaned = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_mail_is_sent_once_and_its_content_erased() {
        let (port, received) = provider(vec!["250 ok"]);
        let (dir, queue) = queue("sent", port);
        queue.push("notes", &mail(), None).unwrap();
        // The same mail again (the app tried its call twice) is the same row.
        queue.push("notes", &mail(), None).unwrap();
        assert_eq!(queue.stats().unwrap().waiting, 1);
        let events = queue.send_due(now()).unwrap();
        assert!(matches!(events.as_slice(), [MailEvent::Sent { app, .. }] if app == "notes"));
        let (to, message) = received.recv().unwrap();
        assert_eq!(to, ["<lea@acme.test>", "<hidden@acme.test>"]);
        assert!(!message.contains("hidden@acme.test"), "{message}");
        assert!(message.contains("Message-ID: <notes.eml_0001.20261224T090000Z@acme.test>"));
        assert_eq!(contents(&queue), 0);
        assert!(queue.send_due(now()).unwrap().is_empty());
        // The app removed and installed again counts from one: its first mail is another one.
        let mut anew = mail();
        anew.at = "2026-12-25T09:00:00Z".into();
        queue.push("notes", &anew, None).unwrap();
        assert_eq!(queue.stats().unwrap().waiting, 1);
        let _cleaned = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_mail_that_cannot_be_noted_does_not_leave() {
        let (port, received) = provider(vec!["250 ok"]);
        let (dir, queue) = queue("full", port);
        queue.push("notes", &mail(), None).unwrap();
        // As a full disk does: every write fails.
        queue.db().execute_batch("PRAGMA query_only = ON").unwrap();
        assert!(queue.send_due(now()).is_err());
        assert!(received.try_recv().is_err());
        queue.db().execute_batch("PRAGMA query_only = OFF").unwrap();
        assert_eq!(queue.send_due(now()).unwrap().len(), 1);
        let _cleaned = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_passing_failure_is_tried_again_and_survives_a_restart() {
        let (port, received) = provider(vec!["451 later", "250 ok"]);
        let (dir, queue) = queue("retry", port);
        queue.push("notes", &mail(), None).unwrap();
        let at = now();
        let events = queue.send_due(at).unwrap();
        assert!(
            matches!(events.as_slice(), [MailEvent::Delayed { attempts: 1, .. }]),
            "{events:?}"
        );
        assert!(queue.send_due(at).unwrap().is_empty(), "not due yet");
        drop(queue);
        let queue = MailQueue::open(&dir, &config(port), "acme.test").unwrap();
        let events = queue.send_due(at + 31).unwrap();
        assert!(matches!(events.as_slice(), [MailEvent::Sent { .. }]));
        assert!(received.recv().is_ok());
        let _cleaned = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_refusal_for_good_and_a_late_code_are_given_up() {
        let (port, _received) = provider(vec!["550 no such person"]);
        let (dir, queue) = queue("refused", port);
        queue.push("notes", &mail(), None).unwrap();
        let events = queue.send_due(now()).unwrap();
        assert!(
            matches!(events.as_slice(), [MailEvent::Failed { error, .. }] if error.contains("550") || error.contains("no such person")),
            "{events:?}"
        );
        let mut code = mail();
        code.message_id = "eml_0002".into();
        queue.push("sign-in", &code, Some(600)).unwrap();
        let events = queue.send_due(now() + 601).unwrap();
        assert!(matches!(events.as_slice(), [MailEvent::Failed { .. }]));
        assert_eq!(contents(&queue), 0);
        assert_eq!(queue.stats().unwrap().failed, 2);
        let _cleaned = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_address_that_does_not_exist_is_written_to_once() {
        let (port, received) = provider(vec!["550 5.1.1 no such person", "250 ok", "250 ok"]);
        let (dir, queue) = queue("bounced", port);
        let mut first = mail();
        first.to[0].email = "Gone@acme.test".into();
        first.bcc.clear();
        queue.push("notes", &first, None).unwrap();
        queue.send_due(now()).unwrap();
        // Another mail, of another app: it leaves for the others alone.
        let mut second = mail();
        second.to[0].email = "gone@acme.test".into();
        queue.push("crm", &second, None).unwrap();
        queue.send_due(now()).unwrap();
        assert_eq!(received.recv().unwrap().0, ["<hidden@acme.test>"]);
        // A sign-in code leaves all the same.
        queue.push(SIGN_IN_LABEL, &first, Some(600)).unwrap();
        queue.send_due(now()).unwrap();
        assert_eq!(received.recv().unwrap().0, ["<Gone@acme.test>"]);

        let told = Mutex::new(Vec::new());
        let news = |ready: bool| {
            queue
                .tell(&|app: &str, mail: &str, news: &MailNews| {
                    let email = news.email.clone().unwrap_or_default();
                    told.lock()
                        .unwrap()
                        .push(format!("{app} {mail} {} {email}", news.status));
                    ready
                })
                .unwrap();
            std::mem::take(&mut *told.lock().unwrap())
        };
        let all = [
            "notes eml_0001 bounced Gone@acme.test",
            "notes eml_0001 failed ",
            "crm eml_0001 blocked gone@acme.test",
            "crm eml_0001 sent ",
        ];
        assert_eq!(news(false), all, "kept while the app cannot take them");
        assert_eq!(news(true), all);
        assert!(news(true).is_empty());

        let blocked = queue.blocked("GONE", 10).unwrap();
        assert_eq!(blocked.len(), 1);
        assert_eq!(
            (blocked[0].why.as_str(), blocked[0].app.as_str()),
            ("bounced", "notes")
        );
        // The command reads the same list, beside the server.
        assert_eq!(read_blocked(&dir, "", 10).unwrap(), blocked);
        assert!(!unblock(&dir, "other@acme.test").unwrap());
        assert!(queue.unblock("Gone@acme.test").unwrap());
        assert!(!queue.unblock("Gone@acme.test").unwrap());
        let _cleaned = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn only_a_missing_recipient_is_a_bounce() {
        assert!(no_such_address(
            "permanent error (550): 5.1.1 <a@b.fr> unknown"
        ));
        assert!(no_such_address("550-5.1.10 null MX"));
        assert!(!no_such_address(
            "permanent error (554): 5.7.1 looks like spam"
        ));
        assert!(!no_such_address("553 5.1.8 sender address rejected"));
        assert!(!no_such_address("550 blocked by 15.1.1.1"));
    }

    #[test]
    fn mail_in_clear_goes_to_this_machine_only() {
        let dir = std::env::temp_dir();
        let far = SmtpConfig {
            host: "smtp.acme.test".into(),
            ..config(25)
        };
        assert!(matches!(
            MailQueue::open(&dir, &far, "acme.test"),
            Err(MailError::Clear(_))
        ));
        let bad = SmtpConfig {
            from: "nobody".into(),
            ..config(25)
        };
        assert!(matches!(
            MailQueue::open(&dir, &bad, "acme.test"),
            Err(MailError::Address(_))
        ));
    }
}
