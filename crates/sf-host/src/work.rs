//! The runs of an app: the work it asked for and that must happen, whatever stops in between. An
//! event for a handler, a timer, a firing of a cron. They live in the app's own database, beside
//! its tables, so that one transaction saves the rows an action writes and the work it starts,
//! or the rows of a step and the step itself. host-core's `work.ts` keeps the same tables and
//! gives the same answers.
//!
//! A run waits (`ready`, with the time it wakes), is handed to the app (`running`) and ends
//! (`done`, or `failed` after its last try). Each time it is handed over it gets a new
//! `attempt`: what an older attempt still sends is refused, so two copies of a run never both
//! write.

use rusqlite::{Connection, OptionalExtension as _, Row, params};
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};

/// Runs of one app handed over at the same time, at most: a slow one does not hold the others.
pub const PARALLEL_RUNS: usize = 10;

pub(crate) const SCHEMA: &str = "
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
";

const SECOND: i64 = 1000;
const DAY: i64 = 86_400 * SECOND;
/// The wait before each new try, in seconds: about a day in all.
const DELAYS: [i64; 8] = [10, 30, 120, 600, 1800, 7200, 21_600, 54_000];
/// A cron comes back by itself: it is tried again only while its time is near.
const CRON_TRIES: i64 = 4;
/// How long a run that ended stays readable.
const KEEP_DONE: i64 = 7 * DAY;
const KEEP_FAILED: i64 = 30 * DAY;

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
    /// `event`, `timer` or `cron`.
    pub kind: String,
    pub name: String,
    pub input: Value,
    /// Who the work is for; null when nobody.
    pub person: Value,
    pub attempt: i64,
    /// How many times it was handed over since its last saved step, this one included.
    pub tries: i64,
    pub scheduled_at: String,
    /// The steps saved so far, in their order.
    pub steps: Vec<(String, Value)>,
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

fn failed(error: &rusqlite::Error) -> HostError {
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

fn iso(ms: i64) -> String {
    jiff::Timestamp::from_millisecond(ms)
        .map(crate::clock::format_timestamp)
        .unwrap_or_default()
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn parsed(cell: &str) -> Value {
    serde_json::from_str(cell).unwrap_or(Value::Null)
}

/// The runs of a database, inside a transaction its owner opened.
pub(crate) struct Work<'a>(pub &'a Connection);

impl Work<'_> {
    fn exec(&self, sql: &str, params: impl rusqlite::Params) -> Result<usize, HostError> {
        self.0.execute(sql, params).map_err(|e| failed(&e))
    }

    fn rows<T>(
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

    /// Saves the work of a batch, in the batch's own transaction.
    pub(crate) fn apply(&self, work: &Value, now: i64) -> Result<(), HostError> {
        let run = work.get("run").map(|run| Attempt {
            id: text(run, "id").unwrap_or_default().to_owned(),
            attempt: run.get("attempt").and_then(Value::as_i64).unwrap_or(0),
        });
        let step = work.get("step");
        let end = work.get("end").and_then(Value::as_bool) == Some(true);
        match &run {
            Some(run) => {
                self.holds(run)?;
                if let Some(step) = step {
                    self.step(&run.id, step)?;
                }
                if end {
                    self.end(&run.id, "done", None, now)?;
                }
            }
            None if step.is_some() || end => {
                return Err(HostError::new(
                    ErrorKind::MalformedCall,
                    "A step, or an end, needs its run.",
                ));
            }
            None => {}
        }
        for timer in list(work, "cancel") {
            let (column, value) = match text(timer, "id") {
                Some(id) => ("id", Some(id)),
                None => ("key", text(timer, "key")),
            };
            self.exec(
                &format!(
                    "DELETE FROM _sf_run WHERE state = 'ready' AND kind = 'timer' AND name = ?1 AND {column} = ?2"
                ),
                params![text(timer, "name"), value],
            )?;
        }
        for run in list(work, "start") {
            self.start(run, now)?;
        }
        Ok(())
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
        let value = step.get("value").unwrap_or(&Value::Null).to_string();
        if value.len() > limits::STEP_VALUE_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "A step value holds at most {} bytes.",
                    limits::STEP_VALUE_BYTES
                ),
            ));
        }
        let saved = self.exec(
            "INSERT OR IGNORE INTO _sf_step (run, name, value) VALUES (?1, ?2, ?3)",
            params![run, name, value],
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

    /// Keeps a new run. A key names one run: a second start with it is ignored (`replace`: takes
    /// the place of the one that waits; one already handed over goes on, without its key).
    pub(crate) fn start(&self, run: &Value, now: i64) -> Result<(), HostError> {
        let input = run.get("input").unwrap_or(&Value::Null).to_string();
        if input.len() > limits::QUEUE_MESSAGE_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "The input of a run holds at most {} bytes.",
                    limits::QUEUE_MESSAGE_BYTES
                ),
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
        self.exec(
            "INSERT OR IGNORE INTO _sf_run (id, kind, name, key, input, person, state, wake, due_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'ready', ?7, ?7)",
            params![
                text(run, "id"),
                text(run, "kind"),
                name,
                key,
                input,
                run.get("person").map(Value::to_string),
                at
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
                    "SELECT id, state, wake, tries FROM _sf_run WHERE name = ?1 AND {column} = ?2"
                ),
                params![text(by, "name"), value],
                |row| {
                    Ok(json!({
                        "id": row.get::<_, String>(0)?,
                        "state": row.get::<_, String>(1)?,
                        "at": row.get::<_, Option<i64>>(2)?.map(iso),
                        "attempts": row.get::<_, i64>(3)?,
                    }))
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
            })
        };
        let columns = "SELECT id, kind, name, input, person, attempt, tries, due_at FROM _sf_run";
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
            run.steps = self.rows(
                "SELECT name, value FROM _sf_step WHERE run = ?1 ORDER BY rowid",
                [&run.id],
                |row| Ok((row.get(0)?, parsed(&row.get::<_, String>(1)?))),
            )?;
            leased.push(run);
        }
        Ok(leased)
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

    fn end(&self, id: &str, state: &str, error: Option<&str>, now: i64) -> Result<(), HostError> {
        self.exec(
            "UPDATE _sf_run SET state = ?2, wake = NULL, ended_at = ?3, error = ?4 WHERE id = ?1",
            params![id, state, now, error],
        )?;
        // What ended long ago goes a little at a time, with those that end now.
        let old: Vec<String> = self.rows(
            "SELECT id FROM _sf_run WHERE state = 'done' AND ended_at <= ?1
             UNION ALL SELECT id FROM _sf_run WHERE state = 'failed' AND ended_at <= ?2 LIMIT 5",
            params![now - KEEP_DONE, now - KEEP_FAILED],
            |row| row.get(0),
        )?;
        for gone in old {
            self.exec("DELETE FROM _sf_step WHERE run = ?1", [&gone])?;
            self.exec("DELETE FROM _sf_run WHERE id = ?1", [&gone])?;
        }
        Ok(())
    }
}
