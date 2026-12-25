//! The time of the host: queues, timers, crons and the durable steps of job runs (host-api/1,
//! C4). The ops (`queue.*`, `schedule.*`, `step.*`) answer through [`sf_core::host::OpHandler`]
//! once sf-host passed the Trust checks (the messages, timers and steps of apps built before runs:
//! see sf-host's `work.rs`); the delivery side ([`Jobs::lease_messages`],
//! [`Jobs::due_timers`], [`Jobs::due_crons`]) is what sf-serve polls to call the app back.

pub mod cron;

use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, IdSource, OpHandler, OpResult, limits};

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, queue TEXT NOT NULL, body TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, enqueued_at TEXT NOT NULL, visible_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS messages_visible ON messages (visible_at);
CREATE TABLE IF NOT EXISTS dedup (queue TEXT NOT NULL, key TEXT NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (queue, key));
CREATE TABLE IF NOT EXISTS timers (slot TEXT PRIMARY KEY, schedule TEXT NOT NULL, id TEXT NOT NULL, key TEXT, run_at TEXT NOT NULL, payload TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS timers_due ON timers (run_at);
CREATE TABLE IF NOT EXISTS crons (name TEXT PRIMARY KEY, next_at TEXT NOT NULL, expression TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS steps (job TEXT NOT NULL, run_id TEXT NOT NULL, step TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (job, run_id, step));
";

/// How long a delivered message stays hidden before it is delivered again, unless acknowledged.
pub const LEASE_SECONDS: i64 = 30;
/// A message, or a timer, is given up after this many attempts.
pub const MAX_ATTEMPTS: i64 = 5;
/// Two sends with the same dedup key within this window enqueue one message.
const DEDUP_SECONDS: i64 = 86_400;

/// A message handed to the app.
#[derive(Debug, Clone, PartialEq)]
pub struct Message {
    pub id: String,
    pub body: Value,
    pub attempts: i64,
    pub enqueued_at: String,
}

/// A timer that is due.
#[derive(Debug, Clone, PartialEq)]
pub struct Timer {
    pub schedule: String,
    pub id: String,
    pub run_at: String,
    pub payload: Value,
    pub attempts: i64,
}

/// A cron of the manifest, as the host fires it.
#[derive(Debug, Clone)]
pub struct CronJob {
    pub name: String,
    pub expression: String,
    pub timezone: String,
}

/// A cron firing that is due: its run id is `<name>@<scheduled_at>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronFire {
    pub name: String,
    pub scheduled_at: String,
}

/// A timer that waits for its time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Waiting {
    pub schedule: String,
    pub id: String,
    pub run_at: String,
    /// How many times it ran and failed.
    pub attempts: i64,
}

/// Why the job store failed.
#[derive(Debug, thiserror::Error)]
pub enum JobsError {
    #[error("job store: {0}")]
    Store(#[from] rusqlite::Error),
    #[error(transparent)]
    Cron(#[from] cron::CronError),
    #[error("unknown time zone `{0}`")]
    TimeZone(String),
}

/// Queues, timers, crons and steps, in one SQLite file (in memory for a recording).
pub struct Jobs {
    conn: Mutex<Connection>,
}

/// A timestamp as the host compares and writes it: parsed, then written back in one form, so
/// that string order is time order.
fn normalize(at: &str) -> Option<String> {
    at.parse::<Timestamp>().ok().map(format_timestamp)
}

fn format_timestamp(at: Timestamp) -> String {
    let millis = at.subsec_millisecond();
    let base = at.strftime("%Y-%m-%dT%H:%M:%S").to_string();
    if millis == 0 {
        format!("{base}Z")
    } else {
        format!("{base}.{millis:03}Z")
    }
}

/// The clock, and the times of a cron.
fn timing(
    now: &str,
    job: &CronJob,
) -> Result<(Timestamp, cron::Cron, jiff::tz::TimeZone), JobsError> {
    let now = now
        .parse()
        .map_err(|_| JobsError::TimeZone(format!("bad clock {now}")))?;
    let tz = jiff::tz::TimeZone::get(&job.timezone)
        .map_err(|_| JobsError::TimeZone(job.timezone.clone()))?;
    Ok((now, cron::Cron::parse(&job.expression)?, tz))
}

fn plus(at: &str, seconds: i64) -> String {
    at.parse::<Timestamp>()
        .ok()
        .and_then(|t| t.checked_add(jiff::SignedDuration::from_secs(seconds)).ok())
        .map_or_else(|| at.to_owned(), format_timestamp)
}

fn store_error(error: &rusqlite::Error) -> HostError {
    HostError::new(
        ErrorKind::Internal,
        format!("The job store failed: {error}"),
    )
}

impl Jobs {
    /// A store that lives as long as the host (the recordings).
    ///
    /// # Errors
    /// When SQLite cannot open.
    pub fn memory() -> Result<Self, JobsError> {
        Self::with(Connection::open_in_memory()?)
    }

    /// A store in a file, kept between runs of `stackforge dev`.
    ///
    /// # Errors
    /// When the file cannot be opened.
    pub fn file(path: &Path) -> Result<Self, JobsError> {
        Self::with(Connection::open(path)?)
    }

    fn with(conn: Connection) -> Result<Self, JobsError> {
        conn.execute_batch(SCHEMA)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn send(
        conn: &Connection,
        queue: &str,
        message: &Value,
        now: &str,
        ids: &dyn IdSource,
    ) -> Result<(String, bool), HostError> {
        let body = message.get("body").cloned().unwrap_or(Value::Null);
        let text = body.to_string();
        if text.len() > limits::QUEUE_MESSAGE_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "A queue message holds at most {} bytes.",
                    limits::QUEUE_MESSAGE_BYTES
                ),
            ));
        }
        let dedup = message.get("dedup_key").and_then(Value::as_str);
        if let Some(key) = dedup {
            let since = plus(now, -DEDUP_SECONDS);
            let known: Option<String> = conn
                .query_row(
                    "SELECT id FROM dedup WHERE queue = ?1 AND key = ?2 AND at > ?3",
                    params![queue, key, since],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| store_error(&e))?;
            if let Some(id) = known {
                return Ok((id, true));
            }
        }
        let id = ids.next_id("msg");
        let delay = message
            .get("delay_seconds")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        conn.execute(
            "INSERT INTO messages (id, queue, body, enqueued_at, visible_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, queue, text, now, plus(now, delay)],
        )
        .map_err(|e| store_error(&e))?;
        if let Some(key) = dedup {
            conn.execute(
                "INSERT OR REPLACE INTO dedup (queue, key, id, at) VALUES (?1, ?2, ?3, ?4)",
                params![queue, key, id, now],
            )
            .map_err(|e| store_error(&e))?;
        }
        Ok((id, false))
    }

    /// Hands out the messages that are due, at most `limit` per queue, and hides them for
    /// [`LEASE_SECONDS`]. A message past [`MAX_ATTEMPTS`] is dropped.
    ///
    /// # Errors
    /// When the store fails.
    pub fn lease_messages(
        &self,
        now: &str,
        limit: usize,
    ) -> Result<Vec<(String, Vec<Message>)>, JobsError> {
        let conn = self.conn();
        conn.execute(
            "DELETE FROM messages WHERE attempts >= ?1 AND visible_at <= ?2",
            params![MAX_ATTEMPTS, now],
        )?;
        let mut statement = conn.prepare(
            "SELECT id, queue, body, attempts, enqueued_at FROM messages WHERE visible_at <= ?1 ORDER BY visible_at, id LIMIT ?2",
        )?;
        let rows: Vec<(String, String, String, i64, String)> = statement
            .query_map(params![now, i64::try_from(limit).unwrap_or(100)], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })?
            .collect::<Result<_, _>>()?;
        drop(statement);
        let hidden = plus(now, LEASE_SECONDS);
        let mut out: Vec<(String, Vec<Message>)> = Vec::new();
        for (id, queue, body, attempts, enqueued_at) in rows {
            conn.execute(
                "UPDATE messages SET attempts = attempts + 1, visible_at = ?2 WHERE id = ?1",
                params![id, hidden],
            )?;
            let message = Message {
                id,
                body: serde_json::from_str(&body).unwrap_or(Value::Null),
                attempts: attempts + 1,
                enqueued_at,
            };
            match out.iter_mut().find(|(q, _)| *q == queue) {
                Some((_, list)) => list.push(message),
                None => out.push((queue, vec![message])),
            }
        }
        Ok(out)
    }

    /// The app acknowledged these messages: they are done.
    ///
    /// # Errors
    /// When the store fails.
    pub fn ack(&self, ids: &[String]) -> Result<(), JobsError> {
        let conn = self.conn();
        for id in ids {
            conn.execute("DELETE FROM messages WHERE id = ?1", [id])?;
        }
        Ok(())
    }

    /// The app asked for a message again in `delay_seconds`.
    ///
    /// # Errors
    /// When the store fails.
    pub fn retry(&self, id: &str, delay_seconds: i64, now: &str) -> Result<(), JobsError> {
        self.conn().execute(
            "UPDATE messages SET visible_at = ?2 WHERE id = ?1",
            params![id, plus(now, delay_seconds.max(0))],
        )?;
        Ok(())
    }

    /// The timers whose time has come. They stay until [`Jobs::timer_done`]; one that fails is
    /// tried again with a growing delay, [`MAX_ATTEMPTS`] times.
    ///
    /// # Errors
    /// When the store fails.
    pub fn due_timers(&self, now: &str, limit: usize) -> Result<Vec<Timer>, JobsError> {
        let conn = self.conn();
        conn.execute("DELETE FROM timers WHERE attempts >= ?1", [MAX_ATTEMPTS])?;
        let mut statement = conn.prepare(
            "SELECT schedule, id, run_at, payload, attempts FROM timers WHERE run_at <= ?1 ORDER BY run_at, id LIMIT ?2",
        )?;
        let timers = statement
            .query_map(
                params![now, i64::try_from(limit).unwrap_or(i64::MAX)],
                |row| {
                    let payload: String = row.get(3)?;
                    Ok(Timer {
                        schedule: row.get(0)?,
                        id: row.get(1)?,
                        run_at: row.get(2)?,
                        payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
                        attempts: row.get(4)?,
                    })
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        drop(statement);
        for timer in &timers {
            // Hidden until the callback answers: a timer that fails comes back later.
            let backoff = 10_i64 * (1 << timer.attempts.clamp(0, 10));
            conn.execute(
                "UPDATE timers SET attempts = attempts + 1, run_at = ?2 WHERE id = ?1",
                params![timer.id, plus(now, backoff)],
            )?;
        }
        Ok(timers)
    }

    /// The app handled a timer.
    ///
    /// # Errors
    /// When the store fails.
    pub fn timer_done(&self, id: &str) -> Result<(), JobsError> {
        self.conn()
            .execute("DELETE FROM timers WHERE id = ?1", [id])?;
        Ok(())
    }

    /// The timers that wait, the earliest first.
    ///
    /// # Errors
    /// When the store fails.
    pub fn waiting(&self) -> Result<Vec<Waiting>, JobsError> {
        let conn = self.conn();
        let mut statement = conn
            .prepare("SELECT schedule, id, run_at, attempts FROM timers WHERE attempts < ?1 ORDER BY run_at, id")?;
        let rows = statement.query_map([MAX_ATTEMPTS], |row| {
            Ok(Waiting {
                schedule: row.get(0)?,
                id: row.get(1)?,
                run_at: row.get(2)?,
                attempts: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Makes the waiting timers of `schedule` due now: how many there were.
    ///
    /// # Errors
    /// When the store fails.
    pub fn hurry(&self, schedule: &str, now: &str) -> Result<usize, JobsError> {
        Ok(self.conn().execute(
            "UPDATE timers SET run_at = ?2 WHERE schedule = ?1 AND run_at > ?2 AND attempts < ?3",
            params![schedule, now, MAX_ATTEMPTS],
        )?)
    }

    /// When each cron fires next, by name; one the host has not looked at yet is not listed.
    ///
    /// # Errors
    /// When the store fails.
    pub fn next_crons(&self) -> Result<Vec<(String, String)>, JobsError> {
        let conn = self.conn();
        let mut statement = conn.prepare("SELECT name, next_at FROM crons ORDER BY name")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// The cron firings that are due: each comes back until [`Jobs::cron_fired`]. A cron seen for the first time
    /// starts from `now`: no firing from before the host started is made up. So does one whose
    /// expression or time zone changed; one that left the manifest is forgotten.
    ///
    /// # Errors
    /// When a cron or a time zone cannot be read, or the store fails.
    pub fn due_crons(&self, now: &str, jobs: &[CronJob]) -> Result<Vec<CronFire>, JobsError> {
        let conn = self.conn();
        let mut due = Vec::new();
        let kept: Vec<String> = {
            let mut statement = conn.prepare("SELECT name FROM crons")?;
            let rows = statement.query_map([], |row| row.get(0))?;
            rows.collect::<Result<_, _>>()?
        };
        for gone in kept.iter().filter(|n| !jobs.iter().any(|j| j.name == **n)) {
            conn.execute("DELETE FROM crons WHERE name = ?1", [gone])?;
        }
        for job in jobs {
            // UTC is left out: the stores written before time zones counted hold it that way.
            let written = if job.timezone == "UTC" {
                job.expression.clone()
            } else {
                format!("{} {}", job.expression, job.timezone)
            };
            let (now_ts, cron, tz) = timing(now, job)?;
            let known: Option<(String, String)> = conn
                .query_row(
                    "SELECT next_at, expression FROM crons WHERE name = ?1",
                    [&job.name],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let next_at = match known {
                Some((at, expression)) if expression == written => at,
                _ => {
                    let next = cron.next_after(now_ts, &tz).map(format_timestamp);
                    let at = next.unwrap_or_default();
                    conn.execute(
                        "INSERT OR REPLACE INTO crons (name, next_at, expression) VALUES (?1, ?2, ?3)",
                        params![job.name, at, written],
                    )?;
                    at
                }
            };
            if !next_at.is_empty() && next_at.as_str() <= now {
                due.push(CronFire {
                    name: job.name.clone(),
                    scheduled_at: next_at.clone(),
                });
            }
        }
        Ok(due)
    }

    /// The app has this firing: its cron moves to its next time after `now`, so that those missed
    /// while the host was stopped collapse into one.
    ///
    /// # Errors
    /// When the cron or its time zone cannot be read, or the store fails.
    pub fn cron_fired(&self, now: &str, job: &CronJob) -> Result<(), JobsError> {
        let (now, cron, tz) = timing(now, job)?;
        let following = cron.next_after(now, &tz).map(format_timestamp);
        self.conn().execute(
            "UPDATE crons SET next_at = ?2 WHERE name = ?1",
            params![job.name, following.unwrap_or_default()],
        )?;
        Ok(())
    }

    /// The crons start over from now: what they missed is not made up. For an app that was
    /// paused, unlike a host that was down.
    ///
    /// # Errors
    /// When the store fails.
    pub fn forget_missed(&self) -> Result<(), JobsError> {
        self.conn().execute("DELETE FROM crons", [])?;
        Ok(())
    }

    fn schedule_at(
        conn: &Connection,
        schedule: &str,
        args: &Value,
        ids: &dyn IdSource,
    ) -> OpResult {
        let run_at = args
            .get("run_at")
            .and_then(Value::as_str)
            .and_then(normalize)
            .ok_or_else(|| {
                HostError::new(
                    ErrorKind::MalformedCall,
                    "Invalid call to schedule.at at args.run_at.",
                )
            })?;
        let key = args.get("key").and_then(Value::as_str);
        let payload = args
            .get("payload")
            .cloned()
            .unwrap_or(Value::Null)
            .to_string();
        let id = ids.next_id("tmr");
        let slot = match key {
            Some(key) => format!("{schedule}:{key}"),
            None => format!("{schedule}:#{id}"),
        };
        let replaced = key.is_some()
            && conn
                .query_row("SELECT 1 FROM timers WHERE slot = ?1", [&slot], |_| Ok(()))
                .optional()
                .map_err(|e| store_error(&e))?
                .is_some();
        conn.execute(
            "INSERT OR REPLACE INTO timers (slot, schedule, id, key, run_at, payload, attempts) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)",
            params![slot, schedule, id, key, run_at, payload],
        )
        .map_err(|e| store_error(&e))?;
        Ok(json!({ "id": id, "replaced": replaced }))
    }
}

impl OpHandler for Jobs {
    fn execute(
        &self,
        op: &str,
        resource: &str,
        args: &Value,
        now: &str,
        ids: &dyn IdSource,
    ) -> OpResult {
        let conn = self.conn();
        match op {
            "queue.send" => {
                let (id, deduplicated) = Self::send(&conn, resource, args, now, ids)?;
                Ok(json!({ "message_id": id, "deduplicated": deduplicated }))
            }
            "queue.send_batch" => {
                let messages = args
                    .get("messages")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut out = Vec::with_capacity(messages.len());
                for message in &messages {
                    out.push(Self::send(&conn, resource, message, now, ids)?.0);
                }
                Ok(json!({ "message_ids": out }))
            }
            "schedule.at" => Self::schedule_at(&conn, resource, args, ids),
            "schedule.cancel" => {
                let cancelled = if let Some(id) = args.get("id").and_then(Value::as_str) {
                    conn.execute(
                        "DELETE FROM timers WHERE schedule = ?1 AND id = ?2",
                        params![resource, id],
                    )
                } else {
                    let key = args.get("key").and_then(Value::as_str).unwrap_or_default();
                    conn.execute(
                        "DELETE FROM timers WHERE schedule = ?1 AND key = ?2",
                        params![resource, key],
                    )
                }
                .map_err(|e| store_error(&e))?;
                Ok(json!({ "cancelled": cancelled > 0 }))
            }
            "step.get" => {
                let run_id = args
                    .get("run_id")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let step = args.get("step").and_then(Value::as_str).unwrap_or_default();
                let value: Option<String> = conn
                    .query_row(
                        "SELECT value FROM steps WHERE job = ?1 AND run_id = ?2 AND step = ?3",
                        params![resource, run_id, step],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|e| store_error(&e))?;
                Ok(match value {
                    Some(v) => {
                        json!({ "found": true, "value": serde_json::from_str::<Value>(&v).unwrap_or(Value::Null) })
                    }
                    None => json!({ "found": false, "value": null }),
                })
            }
            "step.put" => {
                let run_id = args
                    .get("run_id")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let step = args.get("step").and_then(Value::as_str).unwrap_or_default();
                let value = args
                    .get("value")
                    .cloned()
                    .unwrap_or(Value::Null)
                    .to_string();
                if value.len() > limits::STEP_VALUE_BYTES {
                    return Err(HostError::new(
                        ErrorKind::TooLarge,
                        format!(
                            "A step value holds at most {} bytes.",
                            limits::STEP_VALUE_BYTES
                        ),
                    ));
                }
                let stored = conn
                    .execute(
                        "INSERT OR IGNORE INTO steps (job, run_id, step, value) VALUES (?1, ?2, ?3, ?4)",
                        params![resource, run_id, step, value],
                    )
                    .map_err(|e| store_error(&e))?;
                Ok(json!({ "stored": stored > 0 }))
            }
            _ => Err(HostError::new(
                ErrorKind::UnknownOp,
                format!("The op {op} is not served by this host."),
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    struct Counter(Cell<u32>);
    impl IdSource for Counter {
        fn next_id(&self, prefix: &str) -> String {
            self.0.set(self.0.get() + 1);
            format!("{prefix}_{:04}", self.0.get())
        }
    }

    const NOW: &str = "2026-12-17T09:00:00Z";

    #[test]
    fn delivers_acks_and_retries_messages() {
        let jobs = Jobs::memory().unwrap();
        let ids = Counter(Cell::new(0));
        jobs.execute("queue.send", "emails", &json!({"body":{"n":1}}), NOW, &ids)
            .unwrap();
        jobs.execute(
            "queue.send",
            "emails",
            &json!({"body":{"n":2},"delay_seconds":60}),
            NOW,
            &ids,
        )
        .unwrap();
        let leased = jobs.lease_messages(NOW, 10).unwrap();
        assert_eq!(leased.len(), 1);
        assert_eq!(leased[0].1.len(), 1);
        assert_eq!(leased[0].1[0].attempts, 1);
        // Hidden while leased.
        assert!(jobs.lease_messages(NOW, 10).unwrap().is_empty());
        jobs.retry("msg_0001", 0, NOW).unwrap();
        let again = jobs.lease_messages(NOW, 10).unwrap();
        assert_eq!(again[0].1[0].attempts, 2);
        jobs.ack(&["msg_0001".into()]).unwrap();
        let later = jobs.lease_messages("2026-12-17T09:02:00Z", 10).unwrap();
        assert_eq!(later[0].1[0].id, "msg_0002");
    }

    #[test]
    fn fires_timers_and_crons() {
        let jobs = Jobs::memory().unwrap();
        let ids = Counter(Cell::new(0));
        jobs.execute(
            "schedule.at",
            "reminders",
            &json!({"run_at":"2026-12-17T09:00:30.500Z","payload":{"t":1}}),
            NOW,
            &ids,
        )
        .unwrap();
        assert!(jobs.due_timers(NOW, 9).unwrap().is_empty());
        let due = jobs.due_timers("2026-12-17T09:01:00Z", 9).unwrap();
        assert_eq!(due[0].payload, json!({"t":1}));
        jobs.timer_done(&due[0].id).unwrap();
        assert!(
            jobs.due_timers("2026-12-17T10:00:00Z", 9)
                .unwrap()
                .is_empty()
        );

        let crons = [CronJob {
            name: "digest".into(),
            expression: "*/5 * * * *".into(),
            timezone: "UTC".into(),
        }];
        assert!(jobs.due_crons(NOW, &crons).unwrap().is_empty());
        let fired = jobs.due_crons("2026-12-17T09:05:10Z", &crons).unwrap();
        assert_eq!(
            fired,
            vec![CronFire {
                name: "digest".into(),
                scheduled_at: "2026-12-17T09:05:00Z".into()
            }]
        );
        // Due until it is known to be in hand.
        assert_eq!(
            jobs.due_crons("2026-12-17T09:05:20Z", &crons).unwrap(),
            fired
        );
        jobs.cron_fired("2026-12-17T09:05:20Z", &crons[0]).unwrap();
        assert!(
            jobs.due_crons("2026-12-17T09:06:00Z", &crons)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn a_cron_follows_the_manifest() {
        let jobs = Jobs::memory().unwrap();
        let cron = |timezone: &str| CronJob {
            name: "digest".into(),
            expression: "0 12 * * *".into(),
            timezone: timezone.into(),
        };
        jobs.due_crons(NOW, &[cron("UTC")]).unwrap();
        let next = || jobs.next_crons().unwrap();
        assert_eq!(next(), [("digest".into(), "2026-12-17T12:00:00Z".into())]);
        // Another time zone: another next time.
        jobs.due_crons(NOW, &[cron("Europe/Paris")]).unwrap();
        assert_eq!(next(), [("digest".into(), "2026-12-17T11:00:00Z".into())]);
        // Gone from the manifest, then back days later: nothing is owed for the time between.
        jobs.due_crons(NOW, &[]).unwrap();
        assert_eq!(next(), []);
        let back = jobs.due_crons("2026-12-20T13:00:00Z", &[cron("UTC")]);
        assert_eq!(back.unwrap(), vec![]);
    }

    #[test]
    fn a_waiting_timer_can_be_hurried() {
        let jobs = Jobs::memory().unwrap();
        let ids = Counter(Cell::new(0));
        let args = json!({"run_at":"2027-01-01T00:00:00Z","payload":null});
        jobs.execute("schedule.at", "reminders", &args, NOW, &ids)
            .unwrap();
        assert_eq!(jobs.waiting().unwrap()[0].run_at, "2027-01-01T00:00:00Z");
        assert_eq!(jobs.hurry("other", NOW).unwrap(), 0);
        assert!(jobs.due_timers(NOW, 9).unwrap().is_empty());
        assert_eq!(jobs.hurry("reminders", NOW).unwrap(), 1);
        assert_eq!(jobs.due_timers(NOW, 9).unwrap().len(), 1);
    }
}
