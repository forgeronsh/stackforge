//! The runs of an app: the work it asked for and that must happen, whatever stops in between. An
//! event for a handler, a timer, a firing of a cron, a workflow. They live in the app's own database, beside
//! its tables, so that one transaction saves the rows an action writes and the work it starts,
//! or the rows of a step and the step itself. host-core's `work.ts` keeps the same tables and
//! gives the same answers.
//!
//! A run waits for its turn (`ready`, with the time it wakes), is handed to the app (`running`)
//! and ends (`done`, `cancelled`, or `failed` after its last try). A workflow can also stop until
//! a time or an event (`waiting`): what it waits for becomes a step when it is handed over again,
//! so the app finds its steps in one order, always the same. Each time it is handed over it gets a new
//! `attempt`: what an older attempt still sends is refused, so two copies of a run never both
//! write.

use rusqlite::{Connection, OptionalExtension as _, Row, params};
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};

use crate::webhooks::WEBHOOK_BYTES;

/// Runs of one app handed over at the same time, at most: a slow one does not hold the others.
pub const PARALLEL_RUNS: usize = 10;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS _sf_run (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL, name TEXT NOT NULL, key TEXT, input TEXT NOT NULL, person TEXT,
  state TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0,
  wake INTEGER, due_at INTEGER NOT NULL, ended_at INTEGER, error TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS _sf_run_key ON _sf_run (name, key) WHERE key IS NOT NULL;
CREATE INDEX IF NOT EXISTS _sf_run_wake ON _sf_run (wake) WHERE wake IS NOT NULL;
CREATE INDEX IF NOT EXISTS _sf_run_running ON _sf_run (id) WHERE state = 'running';
CREATE INDEX IF NOT EXISTS _sf_run_ended ON _sf_run (state, ended_at) WHERE ended_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS _sf_step (run TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (run, name));
CREATE TABLE IF NOT EXISTS _sf_wait (run TEXT NOT NULL, step TEXT NOT NULL, event TEXT,
  match TEXT, at INTEGER, due INTEGER, value TEXT, signal INTEGER, given INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run, step));
CREATE INDEX IF NOT EXISTS _sf_wait_event ON _sf_wait (event) WHERE due IS NULL;
CREATE TABLE IF NOT EXISTS _sf_signal (seq INTEGER PRIMARY KEY, name TEXT NOT NULL,
  payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS _sf_approval (run TEXT NOT NULL, step TEXT NOT NULL,
  title TEXT NOT NULL, show TEXT NOT NULL, who TEXT NOT NULL, need INTEGER NOT NULL,
  self INTEGER NOT NULL, asked_at INTEGER NOT NULL, until INTEGER, state TEXT NOT NULL,
  PRIMARY KEY (run, step));
CREATE INDEX IF NOT EXISTS _sf_approval_open ON _sf_approval (asked_at) WHERE state = 'open';
CREATE TABLE IF NOT EXISTS _sf_answer (run TEXT NOT NULL, step TEXT NOT NULL,
  person TEXT NOT NULL, approved INTEGER NOT NULL, comment TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (run, step, person));
CREATE TABLE IF NOT EXISTS _sf_compute (seq INTEGER PRIMARY KEY, run TEXT NOT NULL,
  step TEXT NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL, state TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, wake INTEGER,
  UNIQUE (run, step));
CREATE INDEX IF NOT EXISTS _sf_compute_wake ON _sf_compute (wake) WHERE wake IS NOT NULL;
CREATE TABLE IF NOT EXISTS _sf_once (key TEXT PRIMARY KEY, digest TEXT NOT NULL, attempt TEXT,
  result TEXT, until INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS _sf_once_until ON _sf_once (until);
";

/// Columns that came after the tables: an app installed before gets them here.
const ADDED: [(&str, &str, &str); 10] = [
    ("_sf_run", "since", "INTEGER NOT NULL DEFAULT 0"),
    ("_sf_run", "output", "TEXT"),
    ("_sf_run", "sequence", "TEXT"),
    // Who started it, as their ticket says: what they started, a run it starts is theirs too.
    ("_sf_run", "starter", "TEXT"),
    // How many apps led each other to it: the host counts, the app neither says it nor sees it.
    ("_sf_run", "hops", "INTEGER NOT NULL DEFAULT 0"),
    // The version of the app that had it last: a new one takes it only when its code follows.
    ("_sf_run", "code", "TEXT"),
    // A yes is signed with a passkey, on the hosts that have them.
    ("_sf_approval", "sign", "INTEGER NOT NULL DEFAULT 0"),
    ("_sf_approval", "link", "TEXT"),
    ("_sf_step", "kind", "TEXT NOT NULL DEFAULT 'run'"),
    ("_sf_step", "failed", "INTEGER NOT NULL DEFAULT 0"),
];
/// What a wait `w` is, as its step says it.
const WAIT_KIND: &str = "CASE WHEN event IS NOT NULL THEN 'event' WHEN EXISTS (SELECT 1
  FROM _sf_approval a WHERE a.run = w.run AND a.step = w.step) THEN 'approval' WHEN EXISTS (SELECT 1
  FROM _sf_compute c WHERE c.run = w.run AND c.step = w.step) THEN 'compute' ELSE 'sleep' END";
const ADDED_INDEXES: &str = "
CREATE INDEX IF NOT EXISTS _sf_run_sequence ON _sf_run (name, sequence) WHERE sequence IS NOT NULL
  AND ended_at IS NULL;
CREATE INDEX IF NOT EXISTS _sf_run_workflow ON _sf_run (since) WHERE kind = 'workflow'
  AND ended_at IS NULL;
";

/// Makes the tables of the runs, or brings those of an older host up to date.
pub(crate) fn prepare(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(SCHEMA)?;
    for (table, column, kind) in ADDED {
        let known: bool = db.query_row(
            "SELECT count(*) > 0 FROM pragma_table_info(?1) WHERE name = ?2",
            [table, column],
            |row| row.get(0),
        )?;
        if !known {
            db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {kind}"))?;
        }
    }
    db.execute_batch(ADDED_INDEXES)
}

pub(crate) const SECOND: i64 = 1000;
const DAY: i64 = 86_400 * SECOND;
/// The wait before each new try, in seconds: about a day in all.
pub(crate) const DELAYS: [i64; 8] = [10, 30, 120, 600, 1800, 7200, 21_600, 54_000];
/// A cron comes back by itself: it is tried again only while its time is near.
const CRON_TRIES: i64 = 4;
/// The most the delivery of a webhook takes: its body, its id and its event.
const WEBHOOK_INPUT_BYTES: usize = WEBHOOK_BYTES + 4096;
/// How long a run that ended stays readable.
const KEEP_DONE: i64 = 7 * DAY;
const KEEP_FAILED: i64 = 30 * DAY;
/// How long an action asked with a key is held by an attempt that says nothing more.
const ONCE_HELD: i64 = 60 * SECOND;
/// How long its answer is given again.
const ONCE_KEPT: i64 = DAY;

/// One attempt of a run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attempt {
    pub id: String,
    pub attempt: i64,
}

/// A run handed to the app, as the callback `run.advance` carries it.
#[derive(Debug, Clone, PartialEq)]
pub struct LeasedRun {
    pub id: String,
    /// `event`, `timer`, `cron`, `webhook`, `mail`, `bridge` or `workflow`.
    pub kind: String,
    pub name: String,
    pub input: Value,
    /// Who the work is for; null when nobody.
    pub person: Value,
    pub attempt: i64,
    /// How many times it was handed over since its last saved step, this one included.
    pub tries: i64,
    pub scheduled_at: String,
    /// The steps saved so far, in their order, as the callback carries them.
    pub steps: Vec<Value>,
    /// The version of the app that had it last, by digest.
    pub code: Option<String>,
    /// What it waited for when it rested (`name`, `kind`), or `None` when it did not. The last of
    /// `steps` may be of them.
    pub rested: Option<Vec<Value>>,
    /// How many apps led each other to it, for its ticket; the app does not see it.
    pub hops: u32,
}

/// Who starts a run and after how many apps, as their ticket says: never what the app says.
#[derive(Debug, Clone, Copy, Default)]
pub struct Starter<'a> {
    pub person: Option<&'a str>,
    pub hops: u32,
}

impl LeasedRun {
    #[must_use]
    pub fn attempt(&self) -> Attempt {
        Attempt {
            id: self.id.clone(),
            attempt: self.attempt,
        }
    }
}

/// A timer that waits for its time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitingTimer {
    pub schedule: String,
    pub id: String,
    pub run_at: String,
    /// How many times it ran and failed.
    pub attempts: i64,
}

pub(crate) fn failed(error: &rusqlite::Error) -> HostError {
    HostError::new(
        ErrorKind::Internal,
        format!("The runs of the app failed: {error}"),
    )
}

/// Milliseconds since 1970 of a timestamp.
pub(crate) fn millis(at: &str) -> Option<i64> {
    at.parse::<jiff::Timestamp>()
        .ok()
        .map(jiff::Timestamp::as_millisecond)
}

pub(crate) fn iso(ms: i64) -> String {
    jiff::Timestamp::from_millisecond(ms)
        .map(crate::clock::format_timestamp)
        .unwrap_or_default()
}

pub(crate) fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

pub(crate) fn parsed(cell: &str) -> Value {
    serde_json::from_str(cell).unwrap_or(Value::Null)
}

fn step_text(value: &Value) -> Result<String, HostError> {
    let text = value.to_string();
    if text.len() <= limits::STEP_VALUE_BYTES {
        return Ok(text);
    }
    Err(HostError::new(
        ErrorKind::TooLarge,
        format!(
            "A step value holds at most {} bytes.",
            limits::STEP_VALUE_BYTES
        ),
    ))
}

/// The fields to match, always written the same way: two waits for the same thing are told so.
fn sorted(fields: &Value) -> String {
    let mut fields: Vec<(&String, &Value)> = fields.as_object().into_iter().flatten().collect();
    fields.sort_by_key(|(field, _)| *field);
    json!(fields).to_string()
}

/// Whether an event has the fields a wait asks for.
fn matches(fields: Option<&str>, payload: &Value) -> bool {
    let Some(fields) = fields else { return true };
    let fields: Vec<(String, Value)> = serde_json::from_str(fields).unwrap_or_default();
    fields.iter().all(|(field, value)| {
        payload.get(field).is_some_and(|found| {
            // 1 and 1.0 are one number, as in the app's own language.
            found == value || (found.is_number() && found.as_f64() == value.as_f64())
        })
    })
}

/// The runs of a database, inside a transaction its owner opened.
pub(crate) struct Work<'a>(pub &'a Connection);

impl Work<'_> {
    pub(crate) fn exec(
        &self,
        sql: &str,
        params: impl rusqlite::Params,
    ) -> Result<usize, HostError> {
        self.0.execute(sql, params).map_err(|e| failed(&e))
    }

    pub(crate) fn rows<T>(
        &self,
        sql: &str,
        params: impl rusqlite::Params,
        read: impl FnMut(&Row<'_>) -> rusqlite::Result<T>,
    ) -> Result<Vec<T>, HostError> {
        self.0
            .prepare_cached(sql)
            .and_then(|mut s| s.query_map(params, read)?.collect())
            .map_err(|e| failed(&e))
    }

    /// Saves the work of a batch, in the batch's own transaction. Gives what a `once` that takes
    /// an action found.
    pub(crate) fn apply(
        &self,
        work: &Value,
        now: i64,
        by: Starter<'_>,
    ) -> Result<Option<Value>, HostError> {
        let run = work.get("run").map(|run| Attempt {
            id: text(run, "id").unwrap_or_default().to_owned(),
            attempt: run.get("attempt").and_then(Value::as_i64).unwrap_or(0),
        });
        let (step, waits) = (work.get("step"), work.get("waits"));
        let says = |key: &str| work.get(key).and_then(Value::as_bool) == Some(true);
        let (end, park) = (says("end"), says("park"));
        match &run {
            Some(run) => {
                self.holds(run)?;
                if let Some(step) = step {
                    self.step(&run.id, step)?;
                }
                for wait in list(work, "waits") {
                    self.wait(&run.id, wait, now)?;
                }
                if end {
                    self.close(&run.id, work, now)?;
                } else if park {
                    self.park(&run.id, now)?;
                }
            }
            None if step.is_some() || waits.is_some() || park || end => {
                return Err(HostError::new(
                    ErrorKind::MalformedCall,
                    "A step, a wait or an end needs its run.",
                ));
            }
            None => {}
        }
        for timer in list(work, "cancel") {
            let (column, value) = match text(timer, "id") {
                Some(id) => ("id", Some(id)),
                None => ("key", text(timer, "key")),
            };
            if text(timer, "kind") == Some("workflow") {
                let live: Vec<String> = self.rows(
                    &format!(
                        "SELECT id FROM _sf_run WHERE kind = 'workflow' AND name = ?1 AND {column} = ?2 AND ended_at IS NULL"
                    ),
                    params![text(timer, "name"), value],
                    |row| row.get(0),
                )?;
                // In hand, its attempt is over: what it still sends is refused.
                for id in live {
                    self.end(&id, "cancelled", None, now)?;
                }
                continue;
            }
            self.exec(
                &format!(
                    "DELETE FROM _sf_run WHERE state = 'ready' AND kind = 'timer' AND name = ?1 AND {column} = ?2"
                ),
                params![text(timer, "name"), value],
            )?;
        }
        let starts = list(work, "start");
        if !starts.is_empty() {
            let from: Option<String> = match (by.person, &run) {
                (Some(by), _) => Some(by.to_owned()),
                (None, Some(run)) => {
                    self.one("SELECT starter FROM _sf_run WHERE id = ?1", [&run.id])?
                }
                (None, None) => None,
            };
            for run in starts {
                let by = Starter {
                    person: from.as_deref(),
                    ..by
                };
                self.start(run, now, by)?;
            }
        }
        for event in list(work, "signal") {
            self.signal(event, now)?;
        }
        work.get("once")
            .map_or(Ok(None), |once| self.once(once, now))
    }

    /// Takes, keeps or gives back an action asked with a key.
    fn once(&self, once: &Value, now: i64) -> Result<Option<Value>, HostError> {
        let of = |field: &str| text(once, field).unwrap_or_default();
        let (key, attempt, digest) = (of("key"), of("attempt"), of("digest"));
        match of("do") {
            "drop" => {
                self.exec(
                    "DELETE FROM _sf_once WHERE key = ?1 AND attempt = ?2",
                    [key, attempt],
                )?;
                return Ok(None);
            }
            "keep" => {
                let result = once.get("result").map(step_text).transpose()?;
                let kept = self.exec(
                    "UPDATE _sf_once SET attempt = NULL, result = ?3, until = ?4 WHERE key = ?1 AND attempt = ?2",
                    params![key, attempt, result, now + ONCE_KEPT],
                )?;
                if kept == 0 {
                    return Err(HostError::new(
                        ErrorKind::Unavailable,
                        "This took too long: another call with the same key took over.",
                    ));
                }
                return Ok(None);
            }
            _ => {}
        }
        self.exec("DELETE FROM _sf_once WHERE until <= ?1", [now])?;
        let taken = self.exec(
            "INSERT OR IGNORE INTO _sf_once (key, digest, attempt, until) VALUES (?1, ?2, ?3, ?4)",
            params![key, digest, attempt, now + ONCE_HELD],
        )?;
        if taken > 0 {
            return Ok(Some(json!({ "state": "new", "digest": digest })));
        }
        let (first, held, answer): (String, bool, Option<String>) = self
            .0
            .query_row(
                "SELECT digest, attempt IS NOT NULL, result FROM _sf_once WHERE key = ?1",
                [key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|e| failed(&e))?;
        let mut found = json!({ "state": if held { "running" } else { "done" }, "digest": first });
        if let (Some(answer), Some(found)) = (answer, found.as_object_mut()) {
            found.insert("result".to_owned(), parsed(&answer));
        }
        Ok(Some(found))
    }

    /// Refuses what an attempt sends once the run went on without it.
    fn holds(&self, run: &Attempt) -> Result<(), HostError> {
        if self.held(run)?.is_some() {
            return Ok(());
        }
        Err(HostError::new(
            ErrorKind::Unavailable,
            "This attempt of the run is over: another one took its place.",
        ))
    }

    /// The kind and the tries of a run, while this attempt has it.
    fn held(&self, run: &Attempt) -> Result<Option<(String, i64)>, HostError> {
        self.0
            .query_row(
                "SELECT kind, tries FROM _sf_run WHERE id = ?1 AND attempt = ?2 AND state = 'running'",
                params![run.id, run.attempt],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| failed(&e))
    }

    fn step(&self, run: &str, step: &Value) -> Result<(), HostError> {
        let name = text(step, "name").unwrap_or_default();
        let value = step_text(step.get("value").unwrap_or(&Value::Null))?;
        let failed = step.get("failed").and_then(Value::as_bool) == Some(true);
        self.room(run)?;
        let saved = self.exec(
            "INSERT OR IGNORE INTO _sf_step (run, name, value, failed) VALUES (?1, ?2, ?3, ?4)",
            params![run, name, value, failed],
        )?;
        // Two steps of one name side by side: the second must not write its rows as well.
        if saved == 0 {
            return Err(HostError::new(
                ErrorKind::ConstraintFailed,
                format!("The step `{name}` of this run is already saved."),
            ));
        }
        // It moved on: this attempt counts as the first since the step.
        self.exec("UPDATE _sf_run SET tries = 1 WHERE id = ?1", [run])?;
        Ok(())
    }

    fn one<T: rusqlite::types::FromSql>(
        &self,
        sql: &str,
        params: impl rusqlite::Params,
    ) -> Result<T, HostError> {
        self.0
            .query_row(sql, params, |row| row.get(0))
            .map_err(|e| failed(&e))
    }

    /// Refuses one more step, or wait, to a run that has too many: a loop that never ends.
    fn room(&self, run: &str) -> Result<(), HostError> {
        let count: usize = self.one(
            "SELECT (SELECT count(*) FROM _sf_step WHERE run = ?1)
               + (SELECT count(*) FROM _sf_wait WHERE run = ?1 AND given = 0)",
            [run],
        )?;
        if count < limits::RUN_STEPS {
            return Ok(());
        }
        Err(HostError::new(
            ErrorKind::TooLarge,
            format!(
                "A run has at most {} steps: start another one.",
                limits::RUN_STEPS
            ),
        ))
    }

    /// Keeps what a run waits for. An event that came since the run started may already answer.
    fn wait(&self, run: &str, wait: &Value, now: i64) -> Result<(), HostError> {
        let step = text(wait, "step").unwrap_or_default();
        let known: bool = self.one(
            "SELECT EXISTS (SELECT 1 FROM _sf_wait WHERE run = ?1 AND step = ?2)
               OR EXISTS (SELECT 1 FROM _sf_step WHERE run = ?1 AND name = ?2)",
            [run, step],
        )?;
        if known {
            return Ok(());
        }
        self.room(run)?;
        let event = wait.get("event");
        let name = event.and_then(|e| text(e, "name"));
        let fields = event.and_then(|e| e.get("match")).map(sorted);
        self.exec(
            "INSERT INTO _sf_wait (run, step, event, match, at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![run, step, name, fields, text(wait, "at").and_then(millis)],
        )?;
        self.ask(run, wait, now)?;
        self.keep_compute(run, wait, now)?;
        let Some(name) = name else { return Ok(()) };
        let after: i64 = self.one(
            "SELECT max((SELECT since FROM _sf_run WHERE id = ?1), coalesce((SELECT max(signal)
               FROM _sf_wait WHERE run = ?1 AND event = ?2 AND match IS ?3), 0))",
            params![run, name, fields],
        )?;
        let came: Vec<(i64, String)> = self.rows(
            "SELECT seq, payload FROM _sf_signal WHERE name = ?1 AND seq > ?2 ORDER BY seq",
            params![name, after],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let first = came
            .iter()
            .find(|(_, payload)| matches(fields.as_deref(), &parsed(payload)));
        if let Some((signal, payload)) = first {
            self.answer(run, step, *signal, payload, now)?;
        }
        Ok(())
    }

    fn answer(
        &self,
        run: &str,
        step: &str,
        signal: i64,
        payload: &str,
        now: i64,
    ) -> Result<(), HostError> {
        self.exec(
            "UPDATE _sf_wait SET due = ?3, value = ?4, signal = ?5 WHERE run = ?1 AND step = ?2",
            params![run, step, now, payload, signal],
        )?;
        Ok(())
    }

    /// The run stops until one of its waits is over.
    fn park(&self, run: &str, now: i64) -> Result<(), HostError> {
        let (open, next): (i64, Option<i64>) = self
            .0
            .query_row(
                "SELECT count(*), min(CASE WHEN due IS NULL THEN at ELSE ?2 END) FROM _sf_wait
                 WHERE run = ?1 AND given = 0",
                params![run, now],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| failed(&e))?;
        if open == 0 {
            return Err(HostError::new(
                ErrorKind::MalformedCall,
                "A run that stops waits for something.",
            ));
        }
        self.exec(
            "UPDATE _sf_run SET state = 'waiting', tries = 0, wake = ?2 WHERE id = ?1",
            params![run, next],
        )?;
        Ok(())
    }

    /// An event of the app, for the workflows that wait for it now or will in their course.
    fn signal(&self, event: &Value, now: i64) -> Result<(), HostError> {
        let name = text(event, "name").unwrap_or_default();
        let payload = event.get("payload").unwrap_or(&Value::Null);
        let written = payload.to_string();
        if written.len() > limits::QUEUE_MESSAGE_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "An event holds at most {} bytes.",
                    limits::QUEUE_MESSAGE_BYTES
                ),
            ));
        }
        let live: bool = self.one(
            "SELECT EXISTS (SELECT 1 FROM _sf_run WHERE kind = 'workflow' AND ended_at IS NULL)",
            [],
        )?;
        if !live {
            return Ok(());
        }
        self.exec(
            "INSERT INTO _sf_signal (name, payload) VALUES (?1, ?2)",
            [name, &written],
        )?;
        let seq: i64 = self.one("SELECT max(seq) FROM _sf_signal", [])?;
        // Late, the event is not for this wait: its time was over before.
        let waits: Vec<(String, String, Option<String>)> = self.rows(
            "SELECT run, step, match FROM _sf_wait WHERE event = ?1 AND due IS NULL
             AND (at IS NULL OR at > ?2)",
            params![name, now],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        for (run, step, fields) in waits {
            if !matches(fields.as_deref(), payload) {
                continue;
            }
            self.answer(&run, &step, seq, &written, now)?;
            self.exec(
                "UPDATE _sf_run SET wake = ?2 WHERE id = ?1 AND state = 'waiting'",
                params![run, now],
            )?;
        }
        Ok(())
    }

    /// The waits that are over become steps, in the order they ended.
    fn give(&self, run: &str, now: i64) -> Result<(), HostError> {
        self.expire(run, now)?;
        self.exec(
            "UPDATE _sf_wait SET due = at, value = 'null' WHERE run = ?1 AND due IS NULL AND at <= ?2",
            params![run, now],
        )?;
        self.exec(
            &format!(
                "INSERT INTO _sf_step (run, name, value, kind) SELECT run, step, value, {WAIT_KIND}
                 FROM _sf_wait w WHERE run = ?1 AND given = 0 AND due IS NOT NULL ORDER BY due, rowid"
            ),
            [run],
        )?;
        self.exec(
            "UPDATE _sf_wait SET given = 1, value = NULL WHERE run = ?1 AND due IS NOT NULL",
            [run],
        )?;
        Ok(())
    }

    /// Keeps a new run. A key names one run: a second start with it is ignored (`replace`: takes
    /// the place of the one that waits; one already handed over goes on, without its key).
    pub(crate) fn start(&self, run: &Value, now: i64, by: Starter<'_>) -> Result<(), HostError> {
        let input = run.get("input").unwrap_or(&Value::Null).to_string();
        let most = match text(run, "kind") {
            Some("webhook") => WEBHOOK_INPUT_BYTES,
            _ => limits::QUEUE_MESSAGE_BYTES,
        };
        if input.len() > most {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!("The input of a run holds at most {most} bytes."),
            ));
        }
        let (name, key) = (text(run, "name"), text(run, "key"));
        if key.is_some() && run.get("replace").and_then(Value::as_bool) == Some(true) {
            self.exec(
                "DELETE FROM _sf_run WHERE state = 'ready' AND name = ?1 AND key = ?2",
                params![name, key],
            )?;
            self.exec(
                "UPDATE _sf_run SET key = NULL WHERE name = ?1 AND key = ?2",
                params![name, key],
            )?;
        }
        let at = text(run, "at").and_then(millis).unwrap_or(now);
        let order = text(run, "order");
        // Behind another run of its sequence, it has no time to wake: the end of that one gives it.
        let behind: bool = order.is_some()
            && self.one(
                "SELECT EXISTS (SELECT 1 FROM _sf_run WHERE name = ?1 AND sequence = ?2 AND ended_at IS NULL)",
                params![name, order],
            )?;
        self.exec(
            "INSERT OR IGNORE INTO _sf_run (id, kind, name, key, input, person, state, wake, due_at,
               sequence, starter, hops, since)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'ready', ?8, ?7, ?9, ?10, ?11,
               coalesce((SELECT max(seq) FROM _sf_signal), 0))",
            params![
                text(run, "id"),
                text(run, "kind"),
                name,
                key,
                input,
                run.get("person").map(Value::to_string),
                at,
                (!behind).then_some(at),
                order,
                by.person,
                by.hops
            ],
        )?;
        Ok(())
    }

    /// `database.run`: the run of a name by its id, or the last one of its key.
    pub(crate) fn find(&self, by: &Value) -> OpResult {
        let (column, value) = match text(by, "id") {
            Some(id) => ("id", Some(id)),
            None => ("key", text(by, "key")),
        };
        let run = self
            .0
            .query_row(
                &format!(
                    "SELECT id, state, wake, tries, output, error FROM _sf_run WHERE name = ?1 AND {column} = ?2"
                ),
                params![text(by, "name"), value],
                |row| {
                    let mut run = json!({
                        "id": row.get::<_, String>(0)?,
                        "state": row.get::<_, String>(1)?,
                        "at": row.get::<_, Option<i64>>(2)?.map(iso),
                        "attempts": row.get::<_, i64>(3)?,
                    });
                    let output = row.get::<_, Option<String>>(4)?.map(|o| parsed(&o));
                    let error = row.get::<_, Option<String>>(5)?.map(Value::from);
                    if let Some(run) = run.as_object_mut() {
                        run.extend(output.map(|o| ("output".to_owned(), o)));
                        run.extend(error.map(|e| ("error".to_owned(), e)));
                    }
                    Ok(run)
                },
            )
            .optional()
            .map_err(|e| failed(&e))?;
        Ok(json!({ "run": run }))
    }

    /// Hands over the runs whose time has come, the earliest first, as far as there is room and
    /// `most` at once; or the one named, if it waits.
    pub(crate) fn lease(
        &self,
        now: i64,
        only: Option<&str>,
        most: usize,
    ) -> Result<Vec<LeasedRun>, HostError> {
        let read = |row: &Row<'_>| {
            Ok(LeasedRun {
                id: row.get(0)?,
                kind: row.get(1)?,
                name: row.get(2)?,
                input: parsed(&row.get::<_, String>(3)?),
                person: row
                    .get::<_, Option<String>>(4)?
                    .map_or(Value::Null, |p| parsed(&p)),
                // Grows even when the database goes back to an older copy: no number serves twice.
                attempt: now.max(row.get::<_, i64>(5)? + 1),
                tries: row.get::<_, i64>(6)? + 1,
                scheduled_at: iso(row.get(7)?),
                steps: Vec::new(),
                code: row.get(8)?,
                rested: (row.get::<_, String>(9)? == "waiting").then(Vec::new),
                hops: row.get(10)?,
            })
        };
        let columns = "SELECT id, kind, name, input, person, attempt, tries, due_at, code, state, hops FROM _sf_run";
        let due = match only {
            Some(id) => self.rows(
                &format!("{columns} WHERE state = 'ready' AND id = ?1"),
                [id],
                read,
            )?,
            None => {
                let room = PARALLEL_RUNS.saturating_sub(self.running()?).min(most);
                self.rows(
                    &format!("{columns} WHERE wake <= ?1 ORDER BY wake, seq LIMIT ?2"),
                    params![now, i64::try_from(room).unwrap_or(0)],
                    read,
                )?
            }
        };
        let mut leased = Vec::with_capacity(due.len());
        for mut run in due {
            self.exec(
                "UPDATE _sf_run SET state = 'running', attempt = ?2, tries = tries + 1, wake = NULL WHERE id = ?1",
                params![run.id, run.attempt],
            )?;
            if run.rested.is_some() {
                run.rested = Some(self.waits_of(&run.id)?);
            }
            if run.kind == "workflow" {
                self.give(&run.id, now)?;
            }
            run.steps = self.rows(
                "SELECT name, value, kind, failed FROM _sf_step WHERE run = ?1 ORDER BY rowid",
                [&run.id],
                |row| {
                    let mut step = json!({
                        "name": row.get::<_, String>(0)?,
                        "value": parsed(&row.get::<_, String>(1)?),
                    });
                    let kind = Some(row.get::<_, String>(2)?).filter(|kind| kind != "run");
                    let failed = Some(row.get::<_, bool>(3)?).filter(|failed| *failed);
                    if let Some(step) = step.as_object_mut() {
                        step.extend(kind.map(|k| ("kind".to_owned(), json!(k))));
                        step.extend(failed.map(|f| ("failed".to_owned(), json!(f))));
                    }
                    Ok(step)
                },
            )?;
            leased.push(run);
        }
        Ok(leased)
    }

    /// What a run at rest waits for.
    fn waits_of(&self, run: &str) -> Result<Vec<Value>, HostError> {
        self.rows(
            &format!("SELECT w.step, {WAIT_KIND} FROM _sf_wait w WHERE run = ?1 AND given = 0"),
            [run],
            |row| Ok(json!({ "name": row.get::<_, String>(0)?, "kind": row.get::<_, String>(1)? })),
        )
    }

    /// Keeps which version of the app has a run in hand.
    pub(crate) fn ran_by(&self, run: &Attempt, code: &str) -> Result<(), HostError> {
        self.exec(
            "UPDATE _sf_run SET code = ?3 WHERE id = ?1 AND attempt = ?2",
            params![run.id, run.attempt, code],
        )?;
        Ok(())
    }

    /// The versions of the app that the runs not over yet may still need.
    pub(crate) fn codes(&self) -> Result<Vec<String>, HostError> {
        self.rows(
            "SELECT DISTINCT code FROM _sf_run WHERE ended_at IS NULL AND code IS NOT NULL",
            [],
            |row| row.get(0),
        )
    }

    /// How many runs the app has in hand.
    fn running(&self) -> Result<usize, HostError> {
        self.0
            .query_row(
                "SELECT count(*) FROM _sf_run WHERE state = 'running'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map(|n| usize::try_from(n).unwrap_or(0))
            .map_err(|e| failed(&e))
    }

    /// What became of an attempt (`failure`: why it did not end well). The run is done, or tried
    /// again later, or given up: the answer says when it wakes, `None` when it does not. An
    /// attempt that is no longer the last changes nothing: the app ended the run itself with its
    /// last writes, or another attempt has it.
    pub(crate) fn finish(
        &self,
        run: &Attempt,
        failure: Option<&str>,
        now: i64,
    ) -> Result<Option<i64>, HostError> {
        let Some((kind, tries)) = self.held(run)? else {
            return Ok(None);
        };
        let Some(why) = failure else {
            self.end(&run.id, "done", None, now)?;
            return Ok(None);
        };
        let delay = usize::try_from(tries - 1)
            .ok()
            .and_then(|i| DELAYS.get(i))
            .filter(|_| kind != "cron" || tries < CRON_TRIES);
        let Some(delay) = delay else {
            self.end(&run.id, "failed", Some(why), now)?;
            return Ok(None);
        };
        let wake = now + delay * SECOND;
        self.exec(
            "UPDATE _sf_run SET state = 'ready', wake = ?2, error = ?3 WHERE id = ?1",
            params![run.id, wake, why],
        )?;
        Ok(Some(wake))
    }

    /// The attempts in hand when the host stopped are over: their runs start again.
    pub(crate) fn reclaim(&self, now: i64) -> Result<(), HostError> {
        let lost = self.rows(
            "SELECT id, attempt, tries FROM _sf_run WHERE state = 'running'",
            [],
            |row| {
                Ok((
                    Attempt {
                        id: row.get(0)?,
                        attempt: row.get(1)?,
                    },
                    row.get::<_, i64>(2)?,
                ))
            },
        )?;
        for (run, tries) in lost {
            let wake = self.finish(&run, Some("The host stopped during it."), now)?;
            // The first time, it is more likely the host's doing than the run's: no wait.
            if wake.is_some() && tries == 1 {
                self.exec(
                    "UPDATE _sf_run SET wake = ?2 WHERE id = ?1",
                    params![run.id, now],
                )?;
            }
        }
        Ok(())
    }

    /// Puts back a run that could not be handed over, as if it had not been.
    pub(crate) fn release(&self, run: &Attempt, wake: i64) -> Result<(), HostError> {
        self.exec(
            "UPDATE _sf_run SET state = 'ready', tries = tries - 1, wake = ?3
             WHERE id = ?1 AND attempt = ?2 AND state = 'running'",
            params![run.id, run.attempt, wake],
        )?;
        Ok(())
    }

    /// The timers that wait, the next one first.
    pub(crate) fn waiting(&self) -> Result<Vec<WaitingTimer>, HostError> {
        self.rows(
            "SELECT name, id, wake, tries FROM _sf_run WHERE state = 'ready' AND kind = 'timer' ORDER BY wake, seq",
            [],
            |row| {
                Ok(WaitingTimer {
                    schedule: row.get(0)?,
                    id: row.get(1)?,
                    run_at: iso(row.get(2)?),
                    attempts: row.get(3)?,
                })
            },
        )
    }

    /// Makes the waiting timers of `schedule` due now: how many there were.
    pub(crate) fn hurry(&self, schedule: &str, now: i64) -> Result<usize, HostError> {
        self.exec(
            "UPDATE _sf_run SET wake = ?2 WHERE state = 'ready' AND kind = 'timer' AND name = ?1 AND wake > ?2",
            params![schedule, now],
        )
    }

    /// The app ends the run with its last writes.
    fn close(&self, id: &str, work: &Value, now: i64) -> Result<(), HostError> {
        let error = text(work, "error");
        let state = if error.is_some() { "failed" } else { "done" };
        self.end(id, state, error, now)?;
        if let Some(output) = work.get("output") {
            self.exec(
                "UPDATE _sf_run SET output = ?2 WHERE id = ?1",
                params![id, step_text(output)?],
            )?;
        }
        Ok(())
    }

    fn end(&self, id: &str, state: &str, error: Option<&str>, now: i64) -> Result<(), HostError> {
        self.exec(
            "UPDATE _sf_run SET state = ?2, wake = NULL, ended_at = ?3, error = ?4 WHERE id = ?1",
            params![id, state, now, error],
        )?;
        self.exec("DELETE FROM _sf_wait WHERE run = ?1", [id])?;
        // One still running is stopped: nobody waits for it any more.
        self.exec("DELETE FROM _sf_compute WHERE run = ?1", [id])?;
        self.exec(
            "UPDATE _sf_approval SET state = 'cancelled' WHERE run = ?1 AND state = 'open'",
            [id],
        )?;
        // The next of its sequence takes its turn.
        self.exec(
            "UPDATE _sf_run SET wake = max(due_at, ?2) WHERE seq = (
               SELECT min(n.seq) FROM _sf_run r JOIN _sf_run n ON n.name = r.name
                 AND n.sequence = r.sequence AND n.ended_at IS NULL WHERE r.id = ?1)
             AND state = 'ready' AND wake IS NULL",
            params![id, now],
        )?;
        // No event is kept for a run that is over; the last one stays, so that the count goes on.
        self.exec(
            "DELETE FROM _sf_signal WHERE seq < coalesce((SELECT min(since) FROM _sf_run
               WHERE kind = 'workflow' AND ended_at IS NULL), (SELECT max(seq) FROM _sf_signal))",
            [],
        )?;
        // What ended long ago goes a little at a time, with those that end now.
        let old: Vec<String> = self.rows(
            "SELECT id FROM _sf_run WHERE state IN ('done', 'cancelled') AND ended_at <= ?1
             UNION ALL SELECT id FROM _sf_run WHERE state = 'failed' AND ended_at <= ?2 LIMIT 5",
            params![now - KEEP_DONE, now - KEEP_FAILED],
            |row| row.get(0),
        )?;
        for gone in old {
            for table in ["_sf_step", "_sf_approval", "_sf_answer"] {
                self.exec(&format!("DELETE FROM {table} WHERE run = ?1"), [&gone])?;
            }
            self.exec("DELETE FROM _sf_run WHERE id = ?1", [&gone])?;
        }
        Ok(())
    }
}
