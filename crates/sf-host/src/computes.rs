//! The computes of an app: heavy work a workflow asks for (`step.compute`), done apart from the
//! app. The host keeps what is asked beside the run, gives it to whoever has the boxes
//! (`sf-serve`), and wakes the run with what came of it. `packages/host-core/src/work.ts` keeps the
//! same table.
//!
//! One cut off starts again from nothing: its files are kept only once it ended well.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read as _, Write as _};
use std::path::{Path, PathBuf};

use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, limits};

use crate::store::{NewFile, disk_error};
use crate::work::{DELAYS, SECOND, Work, parsed, text};
use crate::{Host, WORK_DATABASE, files, lock, quotas};

const QUOTA: &str = "compute_seconds";
/// The bytes copied at once between a file of the app and one of a job.
const PIECE: usize = 1024 * 1024;

/// A compute as the manifest declares it (`resources.computes.<name>`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Compute {
    pub tools: String,
    /// The script: in the bundle, then on the disk once the bundle is read.
    pub script: PathBuf,
    pub size: String,
    pub timeout_seconds: u64,
    pub outputs: Vec<String>,
}

/// One try of a compute, handed to who runs it.
#[derive(Debug, Clone, PartialEq)]
pub struct LeasedCompute {
    pub run: String,
    pub step: String,
    pub attempt: i64,
    pub name: String,
    pub input: Value,
    /// The files of the app it starts with, by the name they have in its folder.
    pub files: BTreeMap<String, String>,
    /// Where the files it leaves go, by the name they had.
    pub save: BTreeMap<String, String>,
}

fn names(args: &Value, key: &str) -> BTreeMap<String, String> {
    args.get(key)
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter_map(|(name, key)| Some((name.clone(), key.as_str()?.to_owned())))
        .collect()
}

impl Work<'_> {
    /// Keeps the compute a wait asks for.
    pub(crate) fn keep_compute(&self, run: &str, wait: &Value, now: i64) -> Result<(), HostError> {
        let Some(compute) = wait.get("compute") else {
            return Ok(());
        };
        let args = json!({
            "input": compute.get("input"),
            "files": compute.get("files"),
            "save": compute.get("save"),
        })
        .to_string();
        if args.len() > limits::QUEUE_MESSAGE_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "What a compute is asked with holds at most {} bytes: give it the rest as files.",
                    limits::QUEUE_MESSAGE_BYTES
                ),
            ));
        }
        self.exec(
            "INSERT INTO _sf_compute (run, step, name, args, state, wake) VALUES (?1, ?2, ?3, ?4, 'ready', ?5)",
            params![run, text(wait, "step"), text(compute, "name"), args, now],
        )?;
        Ok(())
    }

    /// Hands over the computes whose time has come, the first asked first.
    fn lease_computes(&self, now: i64, most: usize) -> Result<Vec<LeasedCompute>, HostError> {
        let due = self.rows(
            "SELECT run, step, name, args, attempt FROM _sf_compute WHERE wake <= ?1
             ORDER BY wake, seq LIMIT ?2",
            params![now, i64::try_from(most).unwrap_or(0)],
            |row| {
                let args = parsed(&row.get::<_, String>(3)?);
                Ok(LeasedCompute {
                    run: row.get(0)?,
                    step: row.get(1)?,
                    name: row.get(2)?,
                    input: args.get("input").cloned().unwrap_or_default(),
                    files: names(&args, "files"),
                    save: names(&args, "save"),
                    // Grows even when the database goes back to an older copy.
                    attempt: now.max(row.get::<_, i64>(4)? + 1),
                })
            },
        )?;
        for one in &due {
            self.exec(
                "UPDATE _sf_compute SET state = 'running', wake = NULL, attempt = ?3, tries = tries + 1
                 WHERE run = ?1 AND step = ?2",
                params![one.run, one.step, one.attempt],
            )?;
        }
        Ok(due)
    }

    /// Whether this try is still the one that counts: its run goes on, and no other took over.
    fn has_compute(&self, one: &LeasedCompute) -> Result<bool, HostError> {
        self.rows(
            "SELECT 1 FROM _sf_compute WHERE run = ?1 AND step = ?2 AND attempt = ?3 AND state = 'running'",
            params![one.run, one.step, one.attempt],
            |_| Ok(()),
        )
        .map(|found| !found.is_empty())
    }

    /// The compute is over: its run goes on with the answer.
    fn end_compute(&self, one: &LeasedCompute, answer: &Value, now: i64) -> Result<(), HostError> {
        if !self.has_compute(one)? {
            return Ok(());
        }
        self.exec(
            "UPDATE _sf_compute SET state = 'done' WHERE run = ?1 AND step = ?2",
            [&one.run, &one.step],
        )?;
        self.exec(
            "UPDATE _sf_wait SET due = ?3, value = ?4 WHERE run = ?1 AND step = ?2",
            params![one.run, one.step, now, answer.to_string()],
        )?;
        self.exec(
            "UPDATE _sf_run SET wake = ?2 WHERE id = ?1 AND state = 'waiting'",
            params![one.run, now],
        )?;
        Ok(())
    }

    /// The host failed this try: when the next one is, `None` when it was the last.
    fn retry_compute(
        &self,
        one: &LeasedCompute,
        why: &str,
        now: i64,
    ) -> Result<Option<i64>, HostError> {
        let tries = self.rows(
            "SELECT tries FROM _sf_compute WHERE run = ?1 AND step = ?2 AND attempt = ?3 AND state = 'running'",
            params![one.run, one.step, one.attempt],
            |row| row.get::<_, i64>(0),
        )?;
        let Some(tries) = tries.first() else {
            return Ok(None);
        };
        let Some(delay) = usize::try_from(tries - 1).ok().and_then(|i| DELAYS.get(i)) else {
            self.end_compute(one, &failure(why, ""), now)?;
            return Ok(None);
        };
        let wake = now + delay * SECOND;
        self.exec(
            "UPDATE _sf_compute SET state = 'ready', wake = ?3 WHERE run = ?1 AND step = ?2",
            params![one.run, one.step, wake],
        )?;
        Ok(Some(wake))
    }

    /// Those in hand when the host stopped start again.
    fn reclaim_computes(&self, now: i64) -> Result<(), HostError> {
        let lost = self.rows(
            "SELECT run, step, attempt, tries FROM _sf_compute WHERE state = 'running'",
            [],
            |row| {
                let one = LeasedCompute {
                    run: row.get(0)?,
                    step: row.get(1)?,
                    attempt: row.get(2)?,
                    name: String::new(),
                    input: Value::Null,
                    files: BTreeMap::new(),
                    save: BTreeMap::new(),
                };
                Ok((one, row.get::<_, i64>(3)?))
            },
        )?;
        for (one, tries) in lost {
            let wake = self.retry_compute(&one, "The host stopped during it.", now)?;
            // The first time, it is more likely the host's doing than the job's: no wait.
            if wake.is_some() && tries == 1 {
                self.exec(
                    "UPDATE _sf_compute SET wake = ?3 WHERE run = ?1 AND step = ?2",
                    params![one.run, one.step, now],
                )?;
            }
        }
        Ok(())
    }
}

/// What the step gives when the compute failed.
fn failure(why: &str, log: &str) -> Value {
    json!({ "status": "failed", "error": why, "log": log })
}

impl Host {
    /// The computes the app may ask for (`resources.computes` of the manifest), and the data of
    /// the app: their folders are beside it.
    pub fn serve_computes(&mut self, computes: BTreeMap<String, Compute>, data: &Path) {
        self.computes = computes;
        data.clone_into(&mut self.computes_in);
    }

    /// Where the folders of the computes go.
    #[must_use]
    pub fn computes_in(&self) -> &Path {
        &self.computes_in
    }

    #[must_use]
    pub fn computes(&self) -> &BTreeMap<String, Compute> {
        &self.computes
    }

    /// Refuses a compute the manifest does not declare.
    pub(crate) fn check_compute(&self, wait: &Value) -> Result<(), HostError> {
        let Some(name) = wait.pointer("/compute/name").and_then(Value::as_str) else {
            return Ok(());
        };
        let has = |key: &str| {
            let files = wait.pointer(key).and_then(Value::as_object);
            files.is_some_and(|files| !files.is_empty())
        };
        let files = has("/compute/files") || has("/compute/save");
        if files && self.file_limits(WORK_DATABASE).is_none() {
            return Err(HostError::new(
                ErrorKind::ResourceNotDeclared,
                "The files of the app (`resources.blob`) are not declared in the manifest.",
            )
            .with_permission(format!("blob:{WORK_DATABASE}")));
        }
        if self.computes.contains_key(name) {
            return Ok(());
        }
        Err(HostError::new(
            ErrorKind::ResourceNotDeclared,
            format!("The compute `{name}` is not declared in the manifest."),
        )
        .with_permission(format!("compute:{name}")))
    }

    /// Takes the computes that are due, `most` at once; none past the quota of the app.
    ///
    /// # Errors
    /// When the database fails.
    pub fn lease_computes(&self, most: usize) -> Result<Vec<LeasedCompute>, HostError> {
        if let Some(limit) = self.quota(QUOTA)? {
            let used = lock(&self.store).rate_used(&quotas::key(QUOTA), &self.setup.clock.now())?;
            if used >= limit {
                return Ok(Vec::new());
            }
        }
        self.work(|work, now| work.lease_computes(now, most))
    }

    /// Counts what a compute took, however it ended.
    pub fn compute_took(&self, seconds: i64) {
        self.spend_day(QUOTA, seconds);
    }

    /// Whether a try still counts: its run goes on, and no other try took over.
    #[must_use]
    pub fn wants_compute(&self, one: &LeasedCompute) -> bool {
        // A database that does not answer now stops nothing.
        self.work(|work, _| work.has_compute(one)).unwrap_or(true)
    }

    /// The compute failed, and would fail again: its step says why.
    ///
    /// # Errors
    /// When the database fails.
    pub fn fail_compute(&self, one: &LeasedCompute, why: &str, log: &str) -> Result<(), HostError> {
        self.work(|work, now| work.end_compute(one, &failure(why, log), now))
    }

    /// The host failed a try: in how many seconds the next one is, `None` when it was the last.
    ///
    /// # Errors
    /// When the database fails.
    pub fn retry_compute(&self, one: &LeasedCompute, why: &str) -> Result<Option<i64>, HostError> {
        self.work(|work, now| {
            let wake = work.retry_compute(one, why, now)?;
            Ok(wake.map(|at| (at - now) / SECOND))
        })
    }

    /// The computes in hand when the host last stopped start again: called before any is taken.
    ///
    /// # Errors
    /// When the database fails.
    pub fn reclaim_computes(&self) -> Result<(), HostError> {
        self.work(|work, now| work.reclaim_computes(now))
    }

    /// Copies a file of the app to `path`.
    ///
    /// # Errors
    /// `precondition_failed` when the app has no such file; else when the disk fails.
    pub fn copy_file_to(&self, key: &str, path: &Path) -> Result<(), HostError> {
        let found = lock(&self.store).read(WORK_DATABASE, key)?;
        let mut file = found.ok_or_else(|| {
            HostError::new(
                ErrorKind::PreconditionFailed,
                format!("The file `{key}` does not exist."),
            )
        })?;
        let mut to = File::create_new(path).map_err(|e| disk_error(&e))?;
        let mut offset = 0;
        while offset < file.size {
            let piece = usize::try_from(file.size - offset).map_or(PIECE, |left| left.min(PIECE));
            let bytes = file.read(offset, piece).map_err(|e| disk_error(&e))?;
            to.write_all(&bytes).map_err(|e| disk_error(&e))?;
            offset += piece as u64;
        }
        Ok(())
    }

    /// Keeps the files a compute left (their name in its folder, with the file), then ends it with
    /// its `output`: all of them, or none when the app takes one of them not.
    ///
    /// # Errors
    /// `too_large` or `constraint_failed` when the app refuses a file; else when the disk or the
    /// database fails.
    pub fn end_compute(
        &self,
        one: &LeasedCompute,
        output: &Value,
        left: Vec<(String, File)>,
    ) -> Result<(), HostError> {
        let limits = self.file_limits(WORK_DATABASE);
        let mut ready = Vec::with_capacity(left.len());
        let mut total: u64 = 0;
        for (name, mut from) in left {
            let Some(key) = one.save.get(&name) else {
                continue;
            };
            let content_type = files::type_of(&name);
            let mut incoming = self.receive_file()?;
            let mut piece = vec![0; PIECE];
            loop {
                let count = match from.read(&mut piece) {
                    Ok(0) => break,
                    Ok(count) => count,
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                    Err(error) => return Err(disk_error(&error)),
                };
                let bytes = piece.get(..count).unwrap_or_default();
                incoming.write(bytes).map_err(|e| disk_error(&e))?;
                if let Some(limits) = limits {
                    limits.check(incoming.size(), Some(content_type))?;
                }
            }
            incoming.sync().map_err(|e| disk_error(&e))?;
            total = total.saturating_add(incoming.size());
            ready.push((name, key, content_type, incoming));
        }
        self.room_for_files(total)?;
        if !self.work(|work, _| work.has_compute(one))? {
            return Ok(());
        }
        let now = self.setup.clock.now();
        let mut kept = serde_json::Map::new();
        for (name, key, content_type, incoming) in ready {
            kept.insert(name, json!(incoming.size()));
            lock(&self.store).keep(
                incoming,
                &NewFile {
                    resource: WORK_DATABASE,
                    key,
                    content_type: Some(content_type),
                    metadata: None,
                    if_match: None,
                    only_new: false,
                },
                &now,
            )?;
        }
        let answer = json!({ "status": "done", "output": output, "files": kept });
        self.work(|work, now| work.end_compute(one, &answer, now))
    }
}
