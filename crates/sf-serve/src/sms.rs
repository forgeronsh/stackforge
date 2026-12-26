//! The text messages of the apps of a server, sent through the Organization's own account at
//! OVHcloud or Twilio. `sms.ts` of `@stackforge/host-core` asks and reads the same;
//! `fixtures/sms/` says what is expected of both.
//!
//! - The account, the countries it may write to and the limits are one value of the Vault.
//! - A message is kept in `<state>/sms.sqlite` before the app gets its answer, and sent from
//!   there, again later when the provider is down.
//! - The number and the text are erased once the provider took the message; its trace stays a
//!   month and more, to count what each app sent.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use base64::Engine as _;
use rusqlite::{Connection, OptionalExtension as _, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError};
use sf_host::{OutgoingSms, Outside as _, OutsideRequest, sms_parts};
use tokio::sync::Notify;

use crate::outside::Network;
use crate::sign_in::Org;
use crate::vault::{Vault, VaultError};

pub(crate) const DB_FILE: &str = "sms.sqlite";
/// Where the settings are in the Vault: no app has an empty name.
const SETTINGS: &str = "sms.account";
/// What an app may send in a month when nobody said.
pub const LIMIT: i64 = 500;
const MINUTE: i64 = 60_000;
/// The waits before each new try, in minutes: past two hours it is old news.
const RETRIES: [i64; 5] = [1, 5, 15, 30, 60];
/// When the provider is asked what became of a message, in minutes after the last time.
const ASKS: [i64; 5] = [1, 5, 30, 120, 300];
/// How long the trace of a message is kept.
const TRACE: i64 = 35 * 86_400_000;
/// Past it an app is told to slow down.
const WAITING: i64 = 1_000;
/// How long a provider has to answer, and how much of its answer is read.
const ANSWER: Duration = Duration::from_secs(15);
const ANSWER_BYTES: u64 = 64 * 1024;
/// Past it, a phone that was off does not get the message.
const VALID_HOURS: u32 = 6;

/// Why the text messages cannot be kept.
#[derive(Debug, thiserror::Error)]
pub enum SmsError {
    #[error("the text messages cannot be kept: {0}")]
    Store(#[from] rusqlite::Error),
    #[error(transparent)]
    Vault(#[from] VaultError),
}

/// The Organization's account at a provider.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "provider", rename_all = "lowercase")]
pub enum Account {
    Ovh {
        /// The SMS account (`sms-ab12345-1`).
        service: String,
        application: String,
        secret: String,
        consumer: String,
        sender: String,
    },
    Twilio {
        /// `AC…`, then an API key of it (`SK…`) and its secret.
        account: String,
        key: String,
        secret: String,
        /// A number of the account, a name, or a messaging service (`MG…`).
        sender: String,
    },
}

/// Never the keys.
impl std::fmt::Debug for Account {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct(self.provider()).finish_non_exhaustive()
    }
}

fn of_length(text: &str, most: usize, allowed: impl Fn(char) -> bool) -> bool {
    (1..=most).contains(&text.len()) && text.chars().all(allowed)
}

/// What people see as the sender: 3 to 11 letters and digits, a letter at least.
fn is_name(text: &str) -> bool {
    text.len() >= 3
        && of_length(text, 11, |c| c.is_ascii_alphanumeric())
        && text.contains(|c: char| c.is_ascii_alphabetic())
}

/// Digits after a `+`, the first one not zero.
fn is_plus(text: &str, digits: std::ops::RangeInclusive<usize>) -> bool {
    text.strip_prefix('+').is_some_and(|rest| {
        digits.contains(&rest.len())
            && !rest.starts_with('0')
            && rest.chars().all(|c| c.is_ascii_digit())
    })
}

/// A whole number, with its country.
#[must_use]
pub fn is_number(text: &str) -> bool {
    is_plus(text, 7..=15)
}

/// The start of the numbers of a country, or of a part of it: `+33`, `+1514`.
#[must_use]
pub fn is_prefix(text: &str) -> bool {
    is_plus(text, 1..=7)
}

/// A number as a list shows it: its country and its last digits.
#[must_use]
pub fn masked(number: &str) -> String {
    let hidden = number.chars().count().saturating_sub(5);
    let start: String = number.chars().take(3).collect();
    let end: String = number.chars().skip(hidden.saturating_add(3)).collect();
    format!("{start}{}{end}", "•".repeat(hidden))
}

impl Account {
    /// The account in `given`; `None` when something is missing or cannot be one.
    #[must_use]
    pub fn read(given: &Value) -> Option<Self> {
        let account: Self = serde_json::from_value(given.clone()).ok()?;
        let secret = |s: &str| of_length(s, 200, |c| c.is_ascii_graphic());
        let word = |s: &str| of_length(s, 64, |c| c.is_ascii_alphanumeric());
        let id = |s: &str, start: &str| {
            s.strip_prefix(start).is_some_and(|rest| {
                rest.len() == 32 && of_length(rest, 32, |c| matches!(c, '0'..='9' | 'a'..='f'))
            })
        };
        let fine = match &account {
            Self::Ovh {
                service,
                application,
                secret: hidden,
                consumer,
                sender,
            } => {
                let service = service.strip_prefix("sms-").unwrap_or_default();
                of_length(service, 40, |c| {
                    c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'
                }) && word(application)
                    && secret(hidden)
                    && word(consumer)
                    && is_name(sender)
            }
            Self::Twilio {
                account,
                key,
                secret: hidden,
                sender,
            } => {
                id(account, "AC")
                    && id(key, "SK")
                    && secret(hidden)
                    && (is_name(sender) || is_number(sender) || id(sender, "MG"))
            }
        };
        fine.then_some(account)
    }

    #[must_use]
    pub const fn provider(&self) -> &'static str {
        match self {
            Self::Ovh { .. } => "ovh",
            Self::Twilio { .. } => "twilio",
        }
    }

    #[must_use]
    pub fn sender(&self) -> &str {
        match self {
            Self::Ovh { sender, .. } | Self::Twilio { sender, .. } => sender,
        }
    }

    /// OVHcloud signs each call with the account's keys and the time, in seconds; Twilio takes
    /// the key as a password.
    fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<(&str, String)>,
        now: i64,
    ) -> OutsideRequest {
        let (kind, body) = body.unzip();
        let header = |name: &str, value: &str| (name.to_owned(), value.to_owned());
        let (url, mut headers) = match self {
            Self::Ovh {
                service,
                application,
                secret,
                consumer,
                ..
            } => {
                let url = format!("https://eu.api.ovh.com/1.0/sms/{service}{path}");
                let said = body.as_deref().unwrap_or_default();
                let signed = format!("{secret}+{consumer}+{method}+{url}+{said}+{now}");
                let digest = ring::digest::digest(
                    &ring::digest::SHA1_FOR_LEGACY_USE_ONLY,
                    signed.as_bytes(),
                );
                let mut signature = "$1$".to_owned();
                for byte in digest.as_ref() {
                    let _written = write!(signature, "{byte:02x}");
                }
                let headers = vec![
                    header("x-ovh-application", application),
                    header("x-ovh-consumer", consumer),
                    header("x-ovh-timestamp", &now.to_string()),
                    header("x-ovh-signature", &signature),
                ];
                (url, headers)
            }
            Self::Twilio {
                account,
                key,
                secret,
                ..
            } => {
                let url = format!("https://api.twilio.com/2010-04-01/Accounts/{account}/{path}");
                let pass =
                    base64::engine::general_purpose::STANDARD.encode(format!("{key}:{secret}"));
                (url, vec![header("authorization", &format!("Basic {pass}"))])
            }
        };
        // OVHcloud wants it on every call.
        let kind = kind.or(matches!(self, Self::Ovh { .. }).then_some("application/json"));
        headers.extend(kind.map(|kind| header("content-type", kind)));
        OutsideRequest {
            url,
            method: method.to_owned(),
            headers,
            body: body.map(String::into_bytes),
        }
    }

    /// What to ask to send a message; `now` in seconds.
    fn sending(&self, to: &str, text: &str, now: i64) -> OutsideRequest {
        match self {
            Self::Ovh { sender, .. } => {
                let body = json!({
                    "charset": "UTF-8",
                    "class": "phoneDisplay",
                    "coding": if sms_parts(text).gsm { "7bit" } else { "8bit" },
                    "message": text,
                    // Said only to be true: these messages sell nothing.
                    "noStopClause": true,
                    "priority": "high",
                    "receivers": [to],
                    "sender": sender,
                    "senderForResponse": false,
                    "validityPeriod": VALID_HOURS * 60,
                });
                self.call(
                    "POST",
                    "/jobs",
                    Some(("application/json", body.to_string())),
                    now,
                )
            }
            Self::Twilio { sender, .. } => {
                let from = if sender.starts_with("MG") {
                    "MessagingServiceSid"
                } else {
                    "From"
                };
                let form = url::form_urlencoded::Serializer::new(String::new())
                    .append_pair("To", to)
                    .append_pair(from, sender)
                    .append_pair("Body", text)
                    .append_pair("ValidityPeriod", &(VALID_HOURS * 3600).to_string())
                    .finish();
                let body = ("application/x-www-form-urlencoded", form);
                self.call("POST", "Messages.json", Some(body), now)
            }
        }
    }

    /// What to ask to know what became of the message `name`; `now` in seconds.
    fn asking(&self, name: &str, now: i64) -> OutsideRequest {
        let path = match self {
            Self::Ovh { .. } => format!("/outgoing/{name}"),
            Self::Twilio { .. } => format!("Messages/{name}.json"),
        };
        self.call("GET", &path, None, now)
    }

    /// Why, in a word or a number of the provider: a whole sentence could hold the number.
    fn reason(&self, status: u16, said: &Value) -> String {
        if let (Self::Twilio { .. }, Some(code)) = (self, said.get("code").and_then(Value::as_i64))
        {
            return format!("Twilio {code}");
        }
        said.get("errorCode")
            .and_then(Value::as_str)
            .filter(|word| of_length(word, 40, |c| c.is_ascii_alphabetic() || c == '_'))
            .map_or_else(|| format!("HTTP {status}"), str::to_owned)
    }

    fn answer(&self, status: u16, body: &str) -> Answer {
        let said: Value = serde_json::from_str(body).unwrap_or_default();
        let refused = |retry, reason: String| Answer::Refused { retry, reason };
        if !(200..300).contains(&status) {
            let retry = status == 408 || status == 429 || status >= 500;
            return refused(retry, self.reason(status, &said));
        }
        match self {
            Self::Twilio { .. } => said
                .get("sid")
                .and_then(Value::as_str)
                .filter(|name| of_length(name, 64, |c| c.is_ascii_alphanumeric()))
                .map_or_else(
                    || refused(false, "no_answer".to_owned()),
                    |name| Answer::Taken(name.to_owned()),
                ),
            Self::Ovh { .. } => said
                .pointer("/ids/0")
                .filter(|name| name.is_number())
                .map_or_else(
                    || refused(false, "invalid_number".to_owned()),
                    |name| Answer::Taken(name.to_string()),
                ),
        }
    }

    /// What became of a message: whether it arrived, and why not; `None` while it is on its way.
    fn outcome(&self, status: u16, body: &str) -> Option<(bool, Option<String>)> {
        let said: Value = serde_json::from_str(body).ok().filter(|_| status == 200)?;
        let number = |key: &str| said.get(key).and_then(Value::as_i64);
        match self {
            Self::Twilio { .. } => match said.get("status").and_then(Value::as_str)? {
                "delivered" => Some((true, None)),
                "undelivered" | "failed" => Some((
                    false,
                    number("error_code").map(|code| format!("Twilio {code}")),
                )),
                _ => None,
            },
            Self::Ovh { .. } => match (number("deliveryReceipt"), number("ptt")) {
                (Some(1), _) | (_, Some(4)) => Some((true, None)),
                (Some(2 | 16), ptt) => Some((
                    false,
                    ptt.filter(|ptt| *ptt > 0)
                        .map(|ptt| format!("OVH ptt {ptt}")),
                )),
                _ => None,
            },
        }
    }
}

/// What a provider says of a message it was asked to send.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Answer {
    /// Its own name of the message, to ask what became of it.
    Taken(String),
    /// `retry`: the same message may pass later.
    Refused { retry: bool, reason: String },
}

/// The way to the providers; `None` when they do not answer. The tests answer in their place.
type Ask<'a> = &'a dyn Fn(&OutsideRequest) -> Option<(u16, String)>;

fn ask(network: &Network, request: &OutsideRequest) -> Option<(u16, String)> {
    let reply = network.call(request).ok()?;
    Some((
        reply.status,
        String::from_utf8_lossy(&reply.body).into_owned(),
    ))
}

/// What the Organization sends its text messages with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    /// `None` once it was taken away: the limits stay.
    pub account: Option<Account>,
    /// The countries the apps may write to (`+33`).
    pub prefixes: Vec<String>,
    /// What each app may send in a month, as the provider bills it.
    pub limit: i64,
    /// For one app, by its name on this server.
    pub apps: BTreeMap<String, i64>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            account: None,
            prefixes: Vec::new(),
            limit: LIMIT,
            apps: BTreeMap::new(),
        }
    }
}

impl Settings {
    /// # Errors
    /// When the Vault cannot be read.
    pub fn read(vault: &Vault) -> Result<Self, VaultError> {
        let kept = vault.get("", None, SETTINGS)?;
        Ok(kept
            .and_then(|kept| serde_json::from_str(&kept).ok())
            .unwrap_or_default())
    }

    /// # Errors
    /// When the Vault cannot be written.
    pub fn save(&self, vault: &Vault, by: &str) -> Result<(), VaultError> {
        vault.set("", None, SETTINGS, &json!(self).to_string(), by)?;
        Ok(())
    }

    #[must_use]
    pub fn limit_of(&self, app: &str) -> i64 {
        self.apps.get(app).copied().unwrap_or(self.limit)
    }

    /// The account to write to `number` with.
    fn way(&self, number: &str) -> Result<&Account, &'static str> {
        let account = self.account.as_ref().ok_or("not_connected")?;
        if self.prefixes.iter().any(|p| number.starts_with(p.as_str())) {
            Ok(account)
        } else {
            Err("country_closed")
        }
    }
}

/// Sends one message now, past no queue: a test, or the code of a number.
fn send_through(vault: &Vault, to: &str, text: &str, ask: Ask<'_>) -> Result<(), String> {
    let settings = Settings::read(vault).map_err(|e| e.to_string())?;
    let account = settings.way(to)?;
    let Some((status, body)) = ask(&account.sending(to, text, now() / 1000)) else {
        return Err("unreachable".to_owned());
    };
    match account.answer(status, &body) {
        Answer::Taken(_) => Ok(()),
        Answer::Refused { reason, .. } => Err(reason),
    }
}

pub(crate) fn send_now(vault: &Vault, to: &str, text: &str) -> Result<(), String> {
    let network = Network::within(ANSWER, ANSWER_BYTES);
    send_through(vault, to, text, &|request| ask(&network, request))
}

/// Sends one text message now, for an admin who tries the account.
///
/// # Errors
/// Why it did not leave.
pub fn try_account(vault: &Vault, to: &str) -> Result<(), String> {
    send_now(
        vault,
        to,
        "This is a test: the text messages of your apps leave from here.",
    )
}

/// Whether the apps may write to this number now.
pub(crate) fn may_write(vault: &Vault, to: &str) -> Result<(), &'static str> {
    let settings = Settings::read(vault).map_err(|_| "not_sent")?;
    settings.way(to).map(|_| ())
}

/// A text message an app sent, without its text; most of its number is hidden.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sent {
    pub id: String,
    pub number: String,
    pub tag: Option<String>,
    /// Milliseconds since 1970.
    pub at: i64,
    /// `queued`, `sent`, `delivered` or `failed`.
    pub status: String,
    pub parts: i64,
    pub attempts: i64,
    pub reason: Option<String>,
}

fn sent(db: &Connection, app: &str, id: Option<&str>, limit: usize) -> rusqlite::Result<Vec<Sent>> {
    let mut statement = db.prepare(
        "SELECT id, number, tag, at, state, parts, attempts, reason FROM sms
         WHERE app = ?1 AND (?2 IS NULL OR id = ?2) ORDER BY at DESC, seq DESC LIMIT ?3",
    )?;
    let limit = i64::try_from(limit).unwrap_or(i64::MAX);
    let rows = statement.query_map(params![app, id, limit], |r| {
        Ok(Sent {
            id: r.get(0)?,
            number: r.get(1)?,
            tag: r.get(2)?,
            at: r.get(3)?,
            status: r.get(4)?,
            parts: r.get(5)?,
            attempts: r.get(6)?,
            reason: r.get(7)?,
        })
    })?;
    rows.collect()
}

/// What an app sent since the first of the month (UTC), as the provider bills it.
fn used(db: &Connection, app: &str, now: i64) -> rusqlite::Result<i64> {
    db.query_row(
        "SELECT coalesce(sum(parts), 0) FROM sms WHERE app = ?1 AND ref IS NOT NULL
         AND at >= 1000 * unixepoch(?2 / 1000, 'unixepoch', 'start of month')",
        params![app, now],
        |r| r.get(0),
    )
}

/// What an app sent this month and its latest messages.
///
/// # Errors
/// When the queue cannot be read.
pub fn read(state_dir: &Path, app: &str, limit: usize) -> Result<(i64, Vec<Sent>), SmsError> {
    let file = state_dir.join(DB_FILE);
    if !file.is_file() {
        return Ok((0, Vec::new()));
    }
    let db = Connection::open(file)?;
    db.busy_timeout(Duration::from_secs(5))?;
    Ok((used(&db, app, now())?, sent(&db, app, None, limit)?))
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn after(now: i64, minutes: i64) -> i64 {
    now.saturating_add(minutes.saturating_mul(MINUTE))
}

/// A message to send, or to ask news of.
struct Due {
    seq: i64,
    app: String,
    attempts: usize,
    parts: i64,
    /// The number and the text, until the provider took them.
    message: Option<(String, String)>,
    name: String,
}

pub(crate) struct SmsQueue {
    db: Mutex<Connection>,
    vault: Arc<Vault>,
    wake: Notify,
}

impl SmsQueue {
    pub(crate) fn open(state_dir: &Path, vault: Arc<Vault>) -> Result<Self, SmsError> {
        let db = Connection::open(state_dir.join(DB_FILE))?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA secure_delete = ON;
             CREATE TABLE IF NOT EXISTS sms (
               seq INTEGER PRIMARY KEY, app TEXT NOT NULL, id TEXT NOT NULL,
               number TEXT NOT NULL, tag TEXT, at INTEGER NOT NULL, due INTEGER,
               attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'queued',
               receiver TEXT, text TEXT, parts INTEGER NOT NULL, ref TEXT, reason TEXT,
               UNIQUE (app, id));",
        )?;
        db.execute_batch(crate::chat::QUIET)?;
        Ok(Self {
            db: Mutex::new(db),
            vault,
            wake: Notify::new(),
        })
    }

    fn db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps a message of `app` until it is sent, once for each id. False: too many wait.
    fn push(&self, app: &str, message: &OutgoingSms<'_>, at: i64) -> Result<bool, SmsError> {
        let db = self.db();
        let waiting: i64 = db.query_row(
            "SELECT count(*) FROM sms WHERE app = ?1 AND state = 'queued'",
            params![app],
            |r| r.get(0),
        )?;
        if waiting >= WAITING {
            return Ok(false);
        }
        db.execute(
            "INSERT OR IGNORE INTO sms (app, id, number, tag, at, due, receiver, text, parts)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8)",
            params![
                app,
                message.id,
                masked(message.to),
                message.tag,
                at,
                message.to,
                message.text,
                i64::try_from(message.parts).unwrap_or(i64::MAX),
            ],
        )?;
        self.wake.notify_one();
        Ok(true)
    }

    /// Whether `app` is paused: see [`crate::chat::quiet`].
    pub(crate) fn pause(
        &self,
        live: (&str, &str),
        paused_by_forgeron: Option<bool>,
    ) -> Result<(), SmsError> {
        let table = ("sms", "due = NULL, receiver = NULL, text = NULL");
        crate::chat::quiet(&mut self.db(), table, live, paused_by_forgeron)?;
        self.wake.notify_one();
        Ok(())
    }

    fn due(&self, now: i64) -> Result<Option<Due>, SmsError> {
        let found = self.db().query_row(
            "SELECT seq, app, attempts, parts, receiver, text, coalesce(ref, '') FROM sms
             WHERE due <= ?1 AND app NOT IN (SELECT app FROM quiet) ORDER BY due, seq LIMIT 1",
            params![now],
            |r| {
                let (receiver, text): (Option<String>, Option<String>) = (r.get(4)?, r.get(5)?);
                Ok(Due {
                    seq: r.get(0)?,
                    app: r.get(1)?,
                    attempts: r.get(2)?,
                    parts: r.get(3)?,
                    message: receiver.zip(text),
                    name: r.get(6)?,
                })
            },
        );
        Ok(found.optional()?)
    }

    fn settle(&self, seq: i64, state: &str, reason: Option<&str>) -> Result<(), SmsError> {
        self.db().execute(
            "UPDATE sms SET state = ?2, reason = ?3, due = NULL, receiver = NULL, text = NULL
             WHERE seq = ?1",
            params![seq, state, reason],
        )?;
        Ok(())
    }

    fn again(&self, due: &Due, at: Option<i64>, reason: Option<&str>) -> Result<(), SmsError> {
        self.db().execute(
            "UPDATE sms SET due = ?2, attempts = attempts + 1, reason = ?3 WHERE seq = ?1",
            params![due.seq, at, reason],
        )?;
        Ok(())
    }

    fn send(
        &self,
        due: &Due,
        settings: &Settings,
        (to, text): &(String, String),
        now: i64,
        ask: Ask<'_>,
    ) -> Result<(), SmsError> {
        let account = match settings.way(to) {
            Ok(account) => account,
            Err(reason) => return self.settle(due.seq, "failed", Some(reason)),
        };
        let used = used(&self.db(), &due.app, now)?;
        if used.saturating_add(due.parts) > settings.limit_of(&due.app) {
            return self.settle(due.seq, "failed", Some("over_limit"));
        }
        let answer = ask(&account.sending(to, text, now / 1000)).map_or_else(
            || Answer::Refused {
                retry: true,
                reason: "unreachable".to_owned(),
            },
            |(status, body)| account.answer(status, &body),
        );
        match answer {
            Answer::Taken(name) => {
                self.settle(due.seq, "sent", None)?;
                let first = ASKS.first().map(|minutes| after(now, *minutes));
                self.db().execute(
                    "UPDATE sms SET ref = ?2, due = ?3, attempts = 0 WHERE seq = ?1",
                    params![due.seq, name, first],
                )?;
                Ok(())
            }
            Answer::Refused { retry, reason } => {
                match RETRIES.get(due.attempts).filter(|_| retry) {
                    Some(minutes) => self.again(due, Some(after(now, *minutes)), Some(&reason)),
                    None => self.settle(due.seq, "failed", Some(&reason)),
                }
            }
        }
    }

    /// Asks what became of a message the provider took; after a few times, it stays `sent`.
    fn follow(
        &self,
        due: &Due,
        settings: &Settings,
        now: i64,
        ask: Ask<'_>,
    ) -> Result<(), SmsError> {
        let news = settings.account.as_ref().and_then(|account| {
            let (status, body) = ask(&account.asking(&due.name, now / 1000))?;
            account.outcome(status, &body)
        });
        if let Some((arrived, reason)) = news {
            let state = if arrived { "delivered" } else { "failed" };
            return self.settle(due.seq, state, reason.as_deref());
        }
        let next = ASKS.get(due.attempts.saturating_add(1));
        self.again(due, next.map(|minutes| after(now, *minutes)), None)
    }

    /// Sends what is due at `now`, and asks what became of the rest; blocks on the network.
    fn send_due(&self, now: i64, ask: Ask<'_>) -> Result<(), SmsError> {
        self.db().execute(
            "DELETE FROM sms WHERE at < ?1",
            params![now.saturating_sub(TRACE)],
        )?;
        while let Some(due) = self.due(now)? {
            // Read each time: an admin may have just taken the account away.
            let settings = Settings::read(&self.vault)?;
            match &due.message {
                Some(message) => self.send(&due, &settings, message, now, ask)?,
                None => self.follow(&due, &settings, now, ask)?,
            }
        }
        Ok(())
    }

    /// Sends the messages until the task is aborted: at once when one arrives, else when the
    /// turn of the next one comes.
    pub(crate) async fn run(self: Arc<Self>) {
        let network = Arc::new(Network::within(ANSWER, ANSWER_BYTES));
        loop {
            let (queue, network) = (Arc::clone(&self), Arc::clone(&network));
            let done = tokio::task::spawn_blocking(move || {
                queue.send_due(now(), &|request| ask(&network, request))?;
                let next: Option<i64> = queue.db().query_row(
                    "SELECT min(due) FROM sms WHERE app NOT IN (SELECT app FROM quiet)",
                    [],
                    |r| r.get(0),
                )?;
                Ok::<_, SmsError>(next)
            })
            .await;
            // The disk is full, or the Vault cannot be read: looked at again in a minute.
            let next = done.ok().and_then(Result::ok).flatten();
            let wait = next.map_or(MINUTE, |n| n.saturating_sub(now()).clamp(0, MINUTE));
            let wait = Duration::from_millis(u64::try_from(wait).unwrap_or(60_000));
            let _woken = tokio::time::timeout(wait, self.wake.notified()).await;
        }
    }
}

/// The text messages of one app.
pub(crate) struct AppSms {
    pub app: String,
    pub queue: Arc<SmsQueue>,
    pub org: Option<Arc<Org>>,
}

fn unavailable(error: impl std::fmt::Display) -> HostError {
    HostError::new(ErrorKind::Unavailable, error.to_string())
}

impl sf_host::Sms for AppSms {
    fn phone(&self, person: &str) -> Result<Option<String>, HostError> {
        self.org.as_ref().map_or(Ok(None), |org| {
            org.members().phone_of(person).map_err(unavailable)
        })
    }

    fn queue(&self, message: &OutgoingSms<'_>) -> Result<(), HostError> {
        if self
            .queue
            .push(&self.app, message, now())
            .map_err(unavailable)?
        {
            return Ok(());
        }
        let mut error = HostError::new(
            ErrorKind::RateLimited,
            format!("{WAITING} text messages already wait to be sent."),
        );
        error.retry_after = Some(60);
        Err(error)
    }

    fn state(&self, id: &str) -> Result<Option<Value>, HostError> {
        let found = sent(&self.queue.db(), &self.app, Some(id), 1).map_err(unavailable)?;
        Ok(found.into_iter().next().map(|s| {
            let at = chrono::DateTime::from_timestamp_millis(s.at)
                .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
            json!({ "id": s.id, "tag": s.tag, "at": at, "status": s.status, "reason": s.reason })
        }))
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    const NUMBER: &str = "+33612345678";

    fn cases() -> Value {
        serde_json::from_str(include_str!("../../../fixtures/sms/cases.json")).unwrap()
    }

    fn list<'a>(cases: &'a Value, key: &str) -> &'a Vec<Value> {
        cases[key].as_array().unwrap()
    }

    fn asked(request: &OutsideRequest) -> Value {
        let headers: BTreeMap<_, _> = request.headers.iter().cloned().collect();
        let body = request.body.clone().map(|b| String::from_utf8(b).unwrap());
        json!({ "method": request.method, "url": request.url, "headers": headers, "body": body })
    }

    #[test]
    fn the_providers_are_asked_and_read_as_in_the_cloud() {
        let cases = cases();
        for case in list(&cases, "accounts") {
            let known = Account::read(&case["given"]).is_some();
            assert_eq!(Some(known), case["known"].as_bool(), "{case}");
        }
        for case in list(&cases, "masks") {
            assert_eq!(masked(case["number"].as_str().unwrap()), case["shown"]);
        }
        let now = cases["now"].as_i64().unwrap();
        let account = |case: &Value| Account::read(&case["account"]).unwrap();
        let text = |case: &Value, key: &str| case[key].as_str().unwrap().to_owned();
        for case in list(&cases, "sends") {
            let request = account(case).sending(&text(case, "to"), &text(case, "text"), now);
            assert_eq!(asked(&request), case["request"]);
        }
        for case in list(&cases, "asks") {
            let request = account(case).asking(&text(case, "ref"), now);
            assert_eq!(asked(&request), case["request"]);
        }
        let status = |case: &Value| u16::try_from(case["status"].as_u64().unwrap()).unwrap();
        for case in list(&cases, "answers") {
            let answer = match account(case).answer(status(case), &text(case, "body")) {
                Answer::Taken(name) => json!({ "taken": true, "ref": name }),
                Answer::Refused { retry, reason } => {
                    json!({ "taken": false, "retry": retry, "reason": reason })
                }
            };
            assert_eq!(answer, case["answer"], "{case}");
        }
        for case in list(&cases, "outcomes") {
            let end = account(case).outcome(status(case), &text(case, "body"));
            let end = end.map(|(arrived, reason)| {
                let status = if arrived { "delivered" } else { "failed" };
                json!({ "status": status, "reason": reason })
            });
            assert_eq!(json!(end), case["outcome"], "{case}");
        }
    }

    fn queue(name: &str) -> SmsQueue {
        let dir = std::env::temp_dir().join(format!("sf-sms-{name}-{}", std::process::id()));
        let _absent = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let vault = Arc::new(Vault::open_with(&dir, None).unwrap());
        SmsQueue::open(&dir, vault).unwrap()
    }

    fn connect(queue: &SmsQueue, limit: i64) {
        let cases = cases();
        let twilio = list(&cases, "accounts")
            .iter()
            .find(|c| c["given"]["provider"] == "twilio");
        let settings = Settings {
            account: Account::read(&twilio.unwrap()["given"]),
            prefixes: vec!["+33".to_owned()],
            limit,
            apps: BTreeMap::new(),
        };
        settings.save(&queue.vault, "admin").unwrap();
    }

    fn push(queue: &SmsQueue, id: &str, to: &str, at: i64) {
        let message = OutgoingSms {
            id,
            to,
            text: "We come at 9.",
            tag: None,
            parts: 1,
        };
        assert!(queue.push("billing", &message, at).unwrap());
    }

    fn states(queue: &SmsQueue) -> Vec<(String, Option<String>)> {
        let mut found = sent(&queue.db(), "billing", None, 10).unwrap();
        found.sort_by(|a, b| a.id.cmp(&b.id));
        found.into_iter().map(|s| (s.status, s.reason)).collect()
    }

    fn state(status: &str, reason: Option<&str>) -> (String, Option<String>) {
        (status.to_owned(), reason.map(str::to_owned))
    }

    #[test]
    fn a_message_leaves_once_is_erased_and_is_followed_until_it_arrives() {
        let queue = queue("follow");
        connect(&queue, 500);
        let start = now();
        push(&queue, "sms_1", NUMBER, start);
        push(&queue, "sms_1", NUMBER, start);
        let calls = RefCell::new(Vec::new());
        let provider = |request: &OutsideRequest| {
            calls.borrow_mut().push(request.method.clone());
            Some(match calls.borrow().len() {
                1 => (201, r#"{"sid":"SM1"}"#.to_owned()),
                2 => (200, r#"{"status":"sent"}"#.to_owned()),
                _ => (200, r#"{"status":"delivered"}"#.to_owned()),
            })
        };
        queue.send_due(start, &provider).unwrap();
        assert_eq!(states(&queue), [state("sent", None)]);
        let kept: i64 = queue
            .db()
            .query_row("SELECT count(receiver) + count(text) FROM sms", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!((kept, used(&queue.db(), "billing", start).unwrap()), (0, 1));
        for minutes in [1, 6, 1000] {
            queue.send_due(after(start, minutes), &provider).unwrap();
        }
        assert_eq!(states(&queue), [state("delivered", None)]);
        assert_eq!(*calls.borrow(), ["POST", "GET", "GET"]);
    }

    #[test]
    fn a_message_stops_without_an_account_in_a_closed_country_and_at_the_limit() {
        let queue = queue("stops");
        let start = now();
        let provider = |_: &OutsideRequest| Some((201, r#"{"sid":"SM1"}"#.to_owned()));
        push(&queue, "sms_1", NUMBER, start);
        queue.send_due(start, &provider).unwrap();
        connect(&queue, 1);
        push(&queue, "sms_2", "+447700900000", start);
        push(&queue, "sms_3", NUMBER, start);
        push(&queue, "sms_4", NUMBER, start);
        queue.send_due(start, &provider).unwrap();
        assert_eq!(
            states(&queue),
            [
                state("failed", Some("not_connected")),
                state("failed", Some("country_closed")),
                state("sent", None),
                state("failed", Some("over_limit")),
            ]
        );
    }

    #[test]
    fn the_messages_of_a_paused_app_wait_and_those_of_a_stopped_version_never_leave() {
        let queue = queue("quiet");
        connect(&queue, 100);
        let start = now();
        let never = |_: &OutsideRequest| -> Option<(u16, String)> { panic!("nothing is asked") };
        push(&queue, "sms_1", "+33612345678", start);
        queue.pause(("billing", "sha256:1"), Some(true)).unwrap();
        queue.send_due(start, &never).unwrap();
        assert_eq!(states(&queue), [state("queued", None)]);
        queue.pause(("billing", "sha256:2"), None).unwrap();
        queue.send_due(start, &never).unwrap();
        assert_eq!(
            states(&queue),
            [state("failed", Some("its version was stopped"))]
        );
    }

    #[test]
    fn a_provider_that_is_down_is_tried_again_and_a_refusal_is_not() {
        let queue = queue("retry");
        connect(&queue, 500);
        let start = now();
        push(&queue, "sms_1", NUMBER, start);
        let tries = RefCell::new(0);
        let down = |_: &OutsideRequest| {
            *tries.borrow_mut() += 1;
            None
        };
        queue.send_due(start, &down).unwrap();
        assert_eq!(states(&queue), [state("queued", Some("unreachable"))]);
        for hour in 1..10 {
            queue.send_due(after(start, hour * 60), &down).unwrap();
        }
        assert_eq!(*tries.borrow(), 6);
        assert_eq!(states(&queue), [state("failed", Some("unreachable"))]);
        push(&queue, "sms_2", NUMBER, start);
        let refused = |_: &OutsideRequest| Some((400, r#"{"code":21211}"#.to_owned()));
        queue.send_due(start, &refused).unwrap();
        assert_eq!(states(&queue)[1], state("failed", Some("Twilio 21211")));
        assert_eq!(used(&queue.db(), "billing", start).unwrap(), 0);
    }

    #[test]
    fn a_code_leaves_only_where_the_account_may_write() {
        let queue = queue("code");
        let fine = |_: &OutsideRequest| Some((201, r#"{"sid":"SM1"}"#.to_owned()));
        let send = |to: &str| send_through(&queue.vault, to, "123456", &fine);
        assert_eq!(send(NUMBER), Err("not_connected".to_owned()));
        connect(&queue, 0);
        assert_eq!(send("+447700900000"), Err("country_closed".to_owned()));
        assert_eq!(send(NUMBER), Ok(()));
    }
}
