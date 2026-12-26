//! A database resource: one SQLite file per database (in memory for a recording). The schema
//! changes only through the bundle's migrations, applied by the host; SQLite's authorizer refuses
//! every schema, transaction or pragma statement of the app, and a domain granted for reading
//! opens the connection `query_only`.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::types::{Value as Sql, ValueRef};
use rusqlite::{Connection, ErrorCode};
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};
use sha2::{Digest, Sha256};

use crate::clock::{Clock, Started};
use crate::fields::{self, FIELD_TABLES};
use crate::history::{self, HISTORY_TABLES, HistoryRules};
use crate::holds::{self, HOLD_TABLES};
use crate::quotas;
use crate::retention::{self, RETAIN_TABLE, RetainRules};
use crate::search::{self, Search, Words};
use crate::work::{self, Starter, Work};

/// The table where the host notes the migrations it applied. The app cannot read or write it.
const MIGRATIONS_TABLE: &str = "_stackforge_migrations";

/// The host's other tables (the runs). The app cannot reach them either.
const HOST_TABLES: [&str; 6] = [
    "_sf_run",
    "_sf_step",
    "_sf_wait",
    "_sf_signal",
    "_sf_approval",
    "_sf_answer",
];

/// The largest integer JSON carries exactly: beyond it a value is tagged `$bigint`.
const SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// What every database holds besides the app's own tables, made before its migrations: the last
/// number of each sequence (`sequences.next`), before the custom
/// fields and the history. The same as host-core's.
const SHARED_TABLES: &str =
    "CREATE TABLE IF NOT EXISTS _sf_sequence (name TEXT NOT NULL, per TEXT NOT NULL,
  n INTEGER NOT NULL, PRIMARY KEY (name, per)) WITHOUT ROWID";

/// The rows the app erased, by id, written with the deletion itself: `sf-install` reads them when it
/// puts an older copy back. The same as `ERASED_TABLES` of host-core.
const ERASED_TABLE: &str =
    "CREATE TABLE IF NOT EXISTS _sf_erased (\"table\" TEXT NOT NULL, row TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (\"table\", row)) WITHOUT ROWID";

/// The imports and exports of an app, as the SDK writes them (`TRANSFER_TABLES` of host-core).
const TRANSFER_TABLES: &str =
    "CREATE TABLE IF NOT EXISTS _sf_transfer (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
  by TEXT, at TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL)";

/// The texts several people edit at once, as the SDK writes them (`SHARED_TEXT_TABLES` of host-core).
const SHARED_TEXT_TABLES: &str =
    "CREATE TABLE IF NOT EXISTS _sf_text (name TEXT NOT NULL, key TEXT NOT NULL,
  \"table\" TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, edited_at TEXT, people TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (name, key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS _sf_text_update (id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, key TEXT NOT NULL, part INTEGER, data BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS _sf_text_update_of ON _sf_text_update (name, key, id)";

/// A migration of the bundle (`migrations/<timestamp>_<name>.sql`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Migration {
    pub name: String,
    pub sql: String,
}

/// Why the migrations of a database could not be applied.
#[derive(Debug, thiserror::Error)]
pub enum MigrationError {
    #[error("database `{database}`: cannot open: {source}")]
    Open {
        database: String,
        source: rusqlite::Error,
    },
    #[error("database `{database}`: migration `{name}` failed: {source}")]
    Failed {
        database: String,
        name: String,
        source: rusqlite::Error,
    },
    #[error(
        "database `{database}`: migration `{name}` changed after it was applied; write a new migration, or reset the local data"
    )]
    Changed { database: String, name: String },
    #[error("the system has no randomness to give: {0}")]
    Random(#[from] getrandom::Error),
}

/// What a database may still take (the quota `database_bytes`), in bytes.
#[derive(Debug, Clone, Copy)]
pub struct Room {
    pub max: i64,
    /// The app's limit for all its databases, for the message.
    pub limit: i64,
}

pub struct Database {
    conn: Connection,
    read_only: bool,
    /// Set while the host itself runs `BEGIN`, `COMMIT` or `ROLLBACK` for a batch.
    internal: Arc<AtomicBool>,
    /// The time this database has been open. `SQLite` counts the changes of one connection only,
    /// so a count means nothing after a restart: a revision of another epoch never matches.
    epoch: String,
    /// The tables of the runs are there.
    has_runs: bool,
    /// How many of the changes `SQLite` counted were writes of a read (`pending`), undone at
    /// once: `SQLite` does not take them off its count.
    undone: i64,
    /// The words of its search indexes.
    words: Words,
}

impl Database {
    /// Opens the database and applies the migrations it has not seen. Returns their names.
    pub fn open(
        path: Option<&Path>,
        name: &str,
        migrations: &[Migration],
        history: &HistoryRules,
        retain: &RetainRules,
        read_only: bool,
    ) -> Result<(Self, Vec<String>), MigrationError> {
        let open_error = |source| MigrationError::Open {
            database: name.to_owned(),
            source,
        };
        let mut conn = match path {
            Some(path) => Connection::open(path),
            None => Connection::open_in_memory(),
        }
        .map_err(open_error)?;
        conn.execute_batch(&format!(
            "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
             PRAGMA secure_delete = ON;
             CREATE TABLE IF NOT EXISTS {MIGRATIONS_TABLE} (name TEXT PRIMARY KEY, digest TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')));
             {SHARED_TABLES}; {FIELD_TABLES}; {HISTORY_TABLES}; {ERASED_TABLE}; {RETAIN_TABLE}; {HOLD_TABLES};
             {TRANSFER_TABLES}; {SHARED_TEXT_TABLES}"
        ))
        .and_then(|()| history::forget(&conn))
        .and_then(|()| holds::drop_holds(&conn))
        .map_err(open_error)?;
        let mut applied = Vec::new();
        for migration in migrations {
            let digest = format!(
                "sha256:{}",
                crate::hex(&Sha256::digest(migration.sql.as_bytes()))
            );
            let known: Option<String> = conn
                .query_row(
                    &format!("SELECT digest FROM {MIGRATIONS_TABLE} WHERE name = ?1"),
                    [&migration.name],
                    |row| row.get(0),
                )
                .ok();
            match known {
                Some(d) if d == digest => continue,
                Some(_) => {
                    return Err(MigrationError::Changed {
                        database: name.to_owned(),
                        name: migration.name.clone(),
                    });
                }
                None => {}
            }
            let failed = |source| MigrationError::Failed {
                database: name.to_owned(),
                name: migration.name.clone(),
                source,
            };
            // They may be on what the migration changes; the next search builds them again.
            search::drop_all(&conn).map_err(failed)?;
            // One migration, one transaction: it applies whole or not at all.
            conn.execute_batch(&format!(
                "BEGIN; {}; INSERT INTO {MIGRATIONS_TABLE} (name, digest) VALUES ('{}', '{digest}'); COMMIT;",
                migration.sql,
                migration.name.replace('\'', "''")
            ))
            .map_err(|source| {
                let _rollback = conn.execute_batch("ROLLBACK");
                failed(source)
            })?;
            applied.push(migration.name.clone());
        }
        history::keep(&conn, history)
            .and_then(|()| fields::keep(&conn))
            .and_then(|()| retention::keep(&conn, retain))
            .and_then(|()| holds::keep(&conn))
            .map_err(open_error)?;
        if read_only {
            conn.execute_batch("PRAGMA query_only = ON")
                .map_err(open_error)?;
        }
        let internal = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&internal);
        conn.authorizer(Some(move |ctx: AuthContext<'_>| authorize(&ctx, &flag)))
            .map_err(open_error)?;
        let mut seed = [0_u8; 16];
        getrandom::fill(&mut seed)?;
        let epoch = crate::hex(&seed);
        Ok((
            Self {
                conn,
                read_only,
                internal,
                epoch,
                has_runs: false,
                undone: 0,
                words: Words::default(),
            },
            applied,
        ))
    }

    /// The bytes the database holds, free pages left out.
    pub fn size(&self) -> Result<i64, HostError> {
        self.internal.store(true, Ordering::SeqCst);
        let bytes = size(&self.conn);
        self.internal.store(false, Ordering::SeqCst);
        bytes.map_err(|e| HostError::new(ErrorKind::Internal, format!("No size: {e}")))
    }

    /// Runs `work` (a query or a batch) in a transaction that is undone when it makes the
    /// database grow past `room`: what reads or frees room passes on a full one.
    fn within<T>(
        &mut self,
        room: Option<Room>,
        work: impl FnOnce(&mut Self) -> Result<T, HostError>,
    ) -> Result<T, HostError> {
        let before = match room {
            Some(_) => self.size()?,
            None => 0,
        };
        self.internal_sql("BEGIN IMMEDIATE")?;
        let done = work(self).and_then(|result| {
            if let Some(room) = room {
                let after = self.size()?;
                if after > before && after > room.max {
                    return Err(quotas::full("database_bytes", room.limit));
                }
            }
            Ok(result)
        });
        // A constraint checked only by the commit leaves the transaction open.
        let done = done.and_then(|result| self.internal_sql("COMMIT").map(|()| result));
        if done.is_err() {
            self.internal_sql("ROLLBACK")?;
        }
        done
    }

    pub fn query(
        &mut self,
        args: &Value,
        clock: &Clock,
        started: Started,
        room: Option<Room>,
    ) -> OpResult {
        // What these writes take is undone with them.
        let pending = args.get("pending").and_then(Value::as_array);
        if let Some(pending) = pending.filter(|writes| !writes.is_empty()) {
            return self.query_after(args, pending, clock, started);
        }
        match room {
            Some(_) => self.within(room, |db| db.query_alone(args, clock, started)),
            None => self.query_alone(args, clock, started),
        }
    }

    fn query_alone(&mut self, args: &Value, clock: &Clock, started: Started) -> OpResult {
        let mut result = self.run(args, 0, clock, started)?;
        if args.get("track").and_then(Value::as_bool) == Some(true) {
            mark(&mut result, &self.revision()?);
        }
        Ok(result)
    }

    /// The rows of a read once `pending` is written, which is then undone.
    fn query_after(
        &mut self,
        args: &Value,
        pending: &[Value],
        clock: &Clock,
        started: Started,
    ) -> OpResult {
        let revision = self.revision()?;
        let before = self.changes()?;
        self.internal_sql("BEGIN")?;
        let result = self.read_after(pending, clock, started, |db| {
            let written = db.changes()?;
            let rows = db.run(args, pending.len(), clock, started)?;
            if db.changes()? > written {
                return Err(HostError::new(
                    ErrorKind::ForbiddenStatement,
                    "A query with pending writes only reads.",
                ));
            }
            Ok(rows)
        });
        self.internal_sql("ROLLBACK")?;
        self.undone += self.changes()? - before;
        let mut result = result?;
        if args.get("track").and_then(Value::as_bool) == Some(true) {
            mark(&mut result, &revision);
        }
        Ok(result)
    }

    /// What `read` gives once `pending` is written, inside a transaction to undo.
    fn read_after(
        &mut self,
        pending: &[Value],
        clock: &Clock,
        started: Started,
        read: impl FnOnce(&mut Self) -> OpResult,
    ) -> OpResult {
        for (index, write) in pending.iter().enumerate() {
            self.run(write, index, clock, started)?;
        }
        read(self)
    }

    /// Full-text search of a table. Its index is built at the first search, and by the first one
    /// after a migration, a restore or a change of its fields.
    pub fn search(
        &mut self,
        args: &Value,
        clock: &Clock,
        started: Started,
        room: Option<Room>,
    ) -> OpResult {
        if self.read_only {
            return Err(HostError::new(
                ErrorKind::PermissionDenied,
                "Data granted for reading only has no search index.",
            ));
        }
        let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
        let fields: Vec<(&str, f64)> = args
            .get("fields")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .map(|(name, weight)| (name.as_str(), weight.as_f64().unwrap_or(1.0)))
            .collect();
        let limit = args.get("limit").and_then(Value::as_u64);
        let wanted = Search {
            table: text("table"),
            fields,
            text: text("text"),
            typos: args.get("typos").and_then(Value::as_bool).unwrap_or(true),
            filter: args.get("where").map(|filter| {
                let sql = filter.get("sql").and_then(Value::as_str);
                (sql.unwrap_or_default(), params_of(filter))
            }),
            limit: limit
                .and_then(|limit| usize::try_from(limit).ok())
                .unwrap_or(20),
        };
        let names: Vec<&str> = wanted.fields.iter().map(|(name, _)| *name).collect();
        let built_for = json!(names).to_string();
        if !search::is_built(&self.conn, wanted.table, &built_for)
            .map_err(|e| sql_failure(&e, 0))?
        {
            self.within(room, |db| {
                db.internal.store(true, Ordering::SeqCst);
                let built = search::build(&db.conn, wanted.table, &wanted.fields, &built_for);
                db.internal.store(false, Ordering::SeqCst);
                built.map(|()| Value::Null).map_err(|e| sql_failure(&e, 0))
            })?;
        }
        let pending = args.get("pending").and_then(Value::as_array);
        let Some(pending) = pending.filter(|writes| !writes.is_empty()) else {
            let changes = self.changes()?;
            return self.find(&wanted, Some(changes));
        };
        let before = self.changes()?;
        self.internal_sql("BEGIN")?;
        let result = self.read_after(pending, clock, started, |db| db.find(&wanted, None));
        self.internal_sql("ROLLBACK")?;
        self.undone += self.changes()? - before;
        result
    }

    fn find(&mut self, wanted: &Search<'_>, changes: Option<i64>) -> OpResult {
        let found = search::search(&self.conn, wanted, &mut self.words, changes)
            .map_err(|e| sql_failure(&e, 0))?;
        let hits: Vec<Value> = found
            .hits
            .iter()
            .map(|hit| {
                json!({ "id": from_sql(ValueRef::from(&hit.id)), "approximate": hit.approximate })
            })
            .collect();
        Ok(json!({ "hits": hits, "words": found.words }))
    }

    /// The state of the database: the same revision means nothing was written in between.
    fn revision(&self) -> Result<String, HostError> {
        Ok(format!("{}:{}", self.epoch, self.changes()? - self.undone))
    }

    /// The changes `SQLite` counted since the database is open, undone ones included.
    fn changes(&self) -> Result<i64, HostError> {
        self.conn
            .query_row("SELECT total_changes()", [], |row| row.get(0))
            .map_err(|e| sql_failure(&e, 0))
    }

    /// The reads of a batch to make again: none when nothing was written since its revision;
    /// refused when it names none.
    fn to_check<'a>(&self, args: &'a Value) -> Result<&'a [Value], HostError> {
        let Some(reads) = args.get("reads") else {
            return Ok(&[]);
        };
        if reads.get("revision").and_then(Value::as_str) == Some(self.revision()?.as_str()) {
            return Ok(&[]);
        }
        match reads.get("queries").and_then(Value::as_array) {
            Some(queries) if !queries.is_empty() => Ok(queries),
            _ => Err(changed()),
        }
    }

    pub fn batch(
        &mut self,
        args: &Value,
        clock: &Clock,
        started: Started,
        room: Option<Room>,
        by: Starter<'_>,
    ) -> OpResult {
        let work = args.get("work");
        if work.is_some() {
            self.keep_runs()?;
        }
        self.within(room, |db| {
            let results = db.write(args, clock, started)?;
            let mut answer = json!({ "results": results });
            if let Some(work) = work {
                let once = db.internally(|| Work(&db.conn).apply(work, now_of(clock), by))?;
                if let (Some(once), Some(answer)) = (once, answer.as_object_mut()) {
                    answer.insert("once".to_owned(), once);
                }
            }
            Ok(answer)
        })
    }

    /// The statements of a batch, inside its transaction. A read it was decided on runs again
    /// after the statements that were pending at the time (`after`), and must give the same rows.
    fn write(
        &self,
        args: &Value,
        clock: &Clock,
        started: Started,
    ) -> Result<Vec<Value>, HostError> {
        let statements = args.get("statements").and_then(Value::as_array);
        let statements = statements.map(Vec::as_slice).unwrap_or_default();
        let reads = self.to_check(args)?;
        let mut results = Vec::with_capacity(statements.len());
        for index in 0..=statements.len() {
            let place = index as u64;
            for read in reads {
                if read
                    .get("after")
                    .and_then(Value::as_u64)
                    .unwrap_or_default()
                    != place
                {
                    continue;
                }
                let now = digest_of(&self.run(read, index, clock, started)?);
                if read.get("digest").and_then(Value::as_str) != Some(now.as_str()) {
                    return Err(changed());
                }
            }
            if let Some(statement) = statements.get(index) {
                results.push(self.run(statement, index, clock, started)?);
            }
        }
        if fields::touched_by(statements) {
            self.internal.store(true, Ordering::SeqCst);
            let kept = fields::keep(&self.conn);
            self.internal.store(false, Ordering::SeqCst);
            kept.map_err(|e| sql_failure(&e, statements.len()))?;
        }
        let sql = |s: &Value| s.get("sql").and_then(Value::as_str).map(str::to_owned);
        if (statements.iter().filter_map(sql)).any(|sql| sql.contains("_sf_erased")) {
            self.internally(|| search::settle(&self.conn))
                .map_err(|e| sql_failure(&e, statements.len()))?;
        }
        Ok(results)
    }

    /// Reads or moves the runs of the app, in a transaction of its own; `now` in milliseconds.
    pub fn runs<T>(
        &mut self,
        clock: &Clock,
        act: impl FnOnce(&Work<'_>, i64) -> Result<T, HostError>,
    ) -> Result<T, HostError> {
        self.keep_runs()?;
        self.within(None, |db| {
            db.internally(|| act(&Work(&db.conn), now_of(clock)))
        })
    }

    /// Creates the tables of the runs the first time they are needed.
    fn keep_runs(&mut self) -> Result<(), HostError> {
        if !self.has_runs {
            self.internally(|| work::prepare(&self.conn)).map_err(|e| {
                HostError::new(
                    ErrorKind::Internal,
                    format!("The tables of the runs failed: {e}"),
                )
            })?;
            self.has_runs = true;
        }
        Ok(())
    }

    /// Runs statements of the host itself, which the authorizer lets through.
    fn internally<T>(&self, act: impl FnOnce() -> T) -> T {
        self.internal.store(true, Ordering::SeqCst);
        let result = act();
        self.internal.store(false, Ordering::SeqCst);
        result
    }

    fn internal_sql(&self, sql: &str) -> Result<(), HostError> {
        self.internally(|| self.conn.execute_batch(sql))
            .map_err(|e| match sql_failure(&e, 0) {
                failure if failure.kind == ErrorKind::ConstraintFailed => failure,
                _ => HostError::new(ErrorKind::Internal, format!("{sql} failed: {e}")),
            })
    }

    fn run(&self, statement: &Value, index: usize, clock: &Clock, started: Started) -> OpResult {
        let sql = statement
            .get("sql")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if is_forbidden(sql) {
            return Err(forbidden(index));
        }
        if sql.len() > limits::SQL_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "Statement {index} is longer than {} bytes.",
                    limits::SQL_BYTES
                ),
            ));
        }
        let params = params_of(statement);
        let mut prepared = self.conn.prepare(sql).map_err(|e| sql_failure(&e, index))?;
        let columns: Vec<String> = prepared.column_names().map(str::to_owned).collect();
        if !columns.is_empty() {
            let mut rows = prepared
                .query(rusqlite::params_from_iter(params.iter()))
                .map_err(|e| sql_failure(&e, index))?;
            let mut out = Vec::new();
            while let Some(row) = rows.next().map_err(|e| sql_failure(&e, index))? {
                let mut values = Vec::with_capacity(columns.len());
                for i in 0..columns.len() {
                    let value = row.get_ref(i).map_err(|e| sql_failure(&e, index))?;
                    values.push(from_sql(value));
                }
                out.push(Value::Array(values));
            }
            let read = out.len();
            return Ok(json!({
                "columns": columns,
                "rows": out,
                "meta": { "changes": 0, "last_row_id": null, "rows_read": read, "rows_written": 0, "duration_ms": clock.elapsed_ms(started) },
            }));
        }
        let changes = prepared
            .execute(rusqlite::params_from_iter(params.iter()))
            .map_err(|e| sql_failure(&e, index))?;
        let last_row_id = if changes > 0 && is_insert(sql) {
            json!(self.conn.last_insert_rowid())
        } else {
            Value::Null
        };
        Ok(json!({
            "columns": [],
            "rows": [],
            "meta": { "changes": changes, "last_row_id": last_row_id, "rows_read": 0, "rows_written": changes, "duration_ms": clock.elapsed_ms(started) },
        }))
    }
}

fn params_of(statement: &Value) -> Vec<Sql> {
    let params = statement.get("params").and_then(Value::as_array);
    params.into_iter().flatten().map(to_sql).collect()
}

fn now_of(clock: &Clock) -> i64 {
    work::millis(&clock.now()).unwrap_or_default()
}

/// Adds the mark of a tracked read to its result.
fn mark(result: &mut Value, revision: &str) {
    let read = json!({ "revision": revision, "digest": digest_of(result) });
    if let Some(object) = result.as_object_mut() {
        object.insert("read".to_owned(), read);
    }
}

fn changed() -> HostError {
    HostError::new(
        ErrorKind::PreconditionFailed,
        "The data this batch was decided on changed meanwhile.",
    )
}

/// The bytes a database holds, free pages left out.
pub(crate) fn size(conn: &Connection) -> Result<i64, rusqlite::Error> {
    conn.query_row(
        "SELECT (page_count - freelist_count) * page_size
         FROM pragma_page_count, pragma_freelist_count, pragma_page_size",
        [],
        |row| row.get(0),
    )
}

/// The rows of a read as one mark: compared only with a mark made here.
fn digest_of(result: &Value) -> String {
    let rows = json!([result.get("columns"), result.get("rows")]).to_string();
    format!("sha256:{}", crate::hex(&Sha256::digest(rows.as_bytes())))
}

/// The authorizer: what the app may not do even through a statement the prefix check missed.
fn authorize(ctx: &AuthContext<'_>, internal: &AtomicBool) -> Authorization {
    if internal.load(Ordering::SeqCst) {
        return Authorization::Allow;
    }
    let touches_host_table = |table: &str| {
        table.eq_ignore_ascii_case(MIGRATIONS_TABLE)
            || HOST_TABLES
                .iter()
                .any(|name| table.eq_ignore_ascii_case(name))
    };
    match ctx.action {
        AuthAction::Read { table_name, .. }
        | AuthAction::Insert { table_name }
        | AuthAction::Update { table_name, .. }
        | AuthAction::Delete { table_name } => {
            if touches_host_table(table_name) {
                Authorization::Deny
            } else {
                Authorization::Allow
            }
        }
        AuthAction::Select | AuthAction::Function { .. } | AuthAction::Recursive => {
            Authorization::Allow
        }
        // FTS5 reads it before it writes to a search index; it says nothing and changes nothing.
        AuthAction::Pragma {
            pragma_name: "data_version",
            pragma_value: None,
        } => Authorization::Allow,
        _ => Authorization::Deny,
    }
}

const FORBIDDEN: &[&str] = &[
    "create",
    "alter",
    "drop",
    "attach",
    "detach",
    "pragma",
    "vacuum",
    "reindex",
    "begin",
    "commit",
    "rollback",
    "savepoint",
    "release",
];

fn first_word(sql: &str) -> String {
    sql.trim_start()
        .chars()
        .take_while(char::is_ascii_alphabetic)
        .collect::<String>()
        .to_ascii_lowercase()
}

fn is_forbidden(sql: &str) -> bool {
    FORBIDDEN.contains(&first_word(sql).as_str())
}

/// Only an insert has a row id of its own; SQLite would repeat the previous one otherwise.
fn is_insert(sql: &str) -> bool {
    matches!(first_word(sql).as_str(), "insert" | "replace")
}

fn forbidden(index: usize) -> HostError {
    HostError::new(
        ErrorKind::ForbiddenStatement,
        format!(
            "Statement {index} changes the schema or the transaction; use a migration or a batch."
        ),
    )
}

fn sql_failure(error: &rusqlite::Error, index: usize) -> HostError {
    let code = match error {
        rusqlite::Error::SqliteFailure(e, _) => Some(e.code),
        _ => None,
    };
    match code {
        Some(ErrorCode::ReadOnly) => HostError::new(
            ErrorKind::PermissionDenied,
            format!("Statement {index} writes to data granted for reading only."),
        ),
        Some(ErrorCode::ConstraintViolation) => HostError::new(
            ErrorKind::ConstraintFailed,
            format!("Statement {index}: {error}"),
        ),
        Some(ErrorCode::AuthorizationForStatementDenied) => forbidden(index),
        _ => HostError::new(ErrorKind::SqlError, format!("Statement {index}: {error}")),
    }
}

/// A JSON parameter as SQLite takes it: booleans as 1 or 0, tagged blobs and big integers.
fn to_sql(value: &Value) -> Sql {
    match value {
        Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(i64::from(*b)),
        Value::Number(n) => n
            .as_i64()
            .map_or_else(|| Sql::Real(n.as_f64().unwrap_or_default()), Sql::Integer),
        Value::String(s) => Sql::Text(s.clone()),
        Value::Object(o) => {
            if let Some(blob) = o.get("$blob").and_then(Value::as_str) {
                Sql::Blob(STANDARD.decode(blob).unwrap_or_default())
            } else if let Some(big) = o.get("$bigint").and_then(Value::as_str) {
                big.parse()
                    .map_or_else(|_| Sql::Text(big.to_owned()), Sql::Integer)
            } else {
                Sql::Null
            }
        }
        Value::Array(_) => Sql::Null,
    }
}

/// A SQLite value as JSON carries it, as JavaScript reads it: a real with no fraction is an
/// integer, an integer beyond 2^53 is tagged.
fn from_sql(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) if (-SAFE_INTEGER..=SAFE_INTEGER).contains(&i) => json!(i),
        ValueRef::Integer(i) => json!({ "$bigint": i.to_string() }),
        ValueRef::Real(f) => {
            #[expect(
                clippy::cast_possible_truncation,
                reason = "checked to be a whole number within 2^53"
            )]
            let whole = f as i64;
            #[expect(clippy::cast_precision_loss, reason = "whole is within 2^53, so exact")]
            let exact = f.fract() == 0.0
                && (-SAFE_INTEGER..=SAFE_INTEGER).contains(&whole)
                && whole as f64 == f;
            if exact { json!(whole) } else { json!(f) }
        }
        ValueRef::Text(t) => json!(String::from_utf8_lossy(t)),
        ValueRef::Blob(b) => json!({ "$blob": STANDARD.encode(b) }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::approvals::Member;
    use crate::work::PARALLEL_RUNS;

    fn db(read_only: bool) -> Database {
        let migrations = vec![Migration {
            name: "0001_init".into(),
            sql: "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT UNIQUE)".into(),
        }];
        Database::open(
            None,
            "main",
            &migrations,
            &HistoryRules::new(),
            &RetainRules::new(),
            read_only,
        )
        .unwrap()
        .0
    }

    fn query(db: &mut Database, sql: &str) -> OpResult {
        db.query(
            &json!({ "sql": sql }),
            &Clock::Fixed("2026-12-17T09:00:00Z".into()),
            Clock::Fixed(String::new()).started(),
            None,
        )
    }

    #[test]
    fn the_authorizer_refuses_what_the_prefix_check_misses() {
        let mut db = db(false);
        let err = query(
            &mut db,
            "WITH x AS (SELECT 1) SELECT * FROM _stackforge_migrations",
        )
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::ForbiddenStatement);
        let err = query(&mut db, "  /* */ CREATE TABLE u (a)").unwrap_err();
        assert!(matches!(
            err.kind,
            ErrorKind::ForbiddenStatement | ErrorKind::SqlError
        ));
        assert_eq!(
            query(&mut db, "DROP TABLE t").unwrap_err().kind,
            ErrorKind::ForbiddenStatement
        );
    }

    #[test]
    fn a_read_only_database_refuses_writes() {
        let mut db = db(true);
        let err = query(&mut db, "INSERT INTO t (v) VALUES ('a')").unwrap_err();
        assert_eq!(err.kind, ErrorKind::PermissionDenied);
        assert!(query(&mut db, "SELECT * FROM t").is_ok());
    }

    fn at(second: u32) -> Clock {
        Clock::Fixed(format!(
            "2026-12-17T09:{:02}:{:02}Z",
            second / 60,
            second % 60
        ))
    }

    fn batch(db: &mut Database, args: &Value) -> OpResult {
        db.batch(
            args,
            &at(0),
            Clock::Fixed(String::new()).started(),
            None,
            Starter {
                person: Some("ada"),
                hops: 0,
            },
        )
    }

    fn event(id: &str) -> Value {
        json!({ "id": id, "kind": "event", "name": "greet", "input": { "n": 1 } })
    }

    #[test]
    fn a_step_is_saved_with_its_rows_or_not_at_all() {
        let mut db = db(false);
        batch(
            &mut db,
            &json!({ "statements": [], "work": { "start": [event("evt_1")] } }),
        )
        .unwrap();
        let run = db
            .runs(&at(0), |w, now| w.lease(now, None, PARALLEL_RUNS))
            .unwrap()
            .remove(0);
        let step = |value: &str| {
            json!({
                "statements": [{ "sql": "INSERT INTO t (v) VALUES (?)", "params": [value] }],
                "work": { "run": { "id": run.id, "attempt": run.attempt }, "step": { "name": "one", "value": value } },
            })
        };
        batch(&mut db, &step("a")).unwrap();
        // The same step twice, then a step of an attempt that lost the run.
        let twice = batch(&mut db, &step("b")).unwrap_err();
        assert_eq!(twice.kind, ErrorKind::ConstraintFailed);
        db.runs(&at(1), |w, now| w.reclaim(now)).unwrap();
        let again = db
            .runs(&at(1), |w, now| w.lease(now, None, PARALLEL_RUNS))
            .unwrap()
            .remove(0);
        assert!(again.attempt > run.attempt);
        assert_eq!(again.steps, [json!({ "name": "one", "value": "a" })]);
        let late = batch(&mut db, &step("c")).unwrap_err();
        assert_eq!(late.kind, ErrorKind::Unavailable);
        let rows = query(&mut db, "SELECT v FROM t").unwrap();
        assert_eq!(rows["rows"], json!([["a"]]));

        // Its last writes end it, whatever the runtime says next.
        let end = json!({ "statements": [], "work": { "run": { "id": again.id, "attempt": again.attempt }, "end": true } });
        batch(&mut db, &end).unwrap();
        let wake = db.runs(&at(2), |w, now| {
            w.finish(&again.attempt(), Some("late"), now)
        });
        assert_eq!(wake.unwrap(), None);
        let found = db.runs(&at(2), |w, _| {
            w.find(&json!({ "name": "greet", "id": "evt_1" }))
        });
        assert_eq!(found.unwrap()["run"]["state"], "done");
    }

    #[test]
    fn a_run_that_fails_is_tried_again_then_given_up() {
        let mut db = db(false);
        let cron = json!({ "id": "digest@now", "kind": "cron", "name": "digest", "input": null });
        for (run, tries) in [(event("evt_1"), 9), (cron, 4)] {
            db.runs(&at(0), |w, now| w.start(&run, now, Starter::default()))
                .unwrap();
            let mut waits = Vec::new();
            loop {
                let leased = db
                    .runs(&at(0), |w, now| {
                        w.lease(now, run["id"].as_str(), PARALLEL_RUNS)
                    })
                    .unwrap();
                let attempt = leased[0].attempt();
                let wake = db.runs(&at(0), |w, now| {
                    Ok(w.finish(&attempt, Some("no"), now)?
                        .map(|at| (at - now) / 1000))
                });
                match wake.unwrap() {
                    Some(seconds) => waits.push(seconds),
                    None => break,
                }
            }
            assert_eq!(waits.len() + 1, tries);
            assert_eq!(waits[..3], [10, 30, 120]);
        }
    }

    #[test]
    fn hands_over_ten_runs_at_most() {
        let mut db = db(false);
        let runs: Vec<Value> = (0..12).map(|n| event(&format!("evt_{n}"))).collect();
        batch(
            &mut db,
            &json!({ "statements": [], "work": { "start": runs } }),
        )
        .unwrap();
        let first = db
            .runs(&at(0), |w, now| w.lease(now, None, PARALLEL_RUNS))
            .unwrap();
        assert_eq!(first.len(), crate::PARALLEL_RUNS);
        assert!(
            db.runs(&at(0), |w, now| w.lease(now, None, PARALLEL_RUNS))
                .unwrap()
                .is_empty()
        );
        db.runs(&at(0), |w, now| w.finish(&first[0].attempt(), None, now))
            .unwrap();
        // One that could not be handed over keeps its tries, and gives its place too.
        db.runs(&at(0), |w, now| {
            w.release(&first[1].attempt(), now + 60_000)
        })
        .unwrap();
        let next = db
            .runs(&at(0), |w, now| w.lease(now, None, PARALLEL_RUNS))
            .unwrap();
        assert_eq!(
            next.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["evt_10", "evt_11"]
        );
        let back = db
            .runs(&at(61), |w, now| w.lease(now, Some("evt_1"), PARALLEL_RUNS))
            .unwrap();
        assert_eq!(back[0].tries, 1);
    }

    #[test]
    fn a_workflow_waits_for_a_time_and_an_event_in_its_order() {
        let mut db = db(false);
        let flow = |id: &str| json!({ "id": id, "kind": "workflow", "name": "buy", "input": null, "order": "one" });
        let work = |work: Value| json!({ "statements": [], "work": work });
        let lease = |db: &mut Database, second: u32| {
            db.runs(&at(second), |w, now| w.lease(now, None, PARALLEL_RUNS))
                .unwrap()
        };
        let state = |db: &mut Database, id: &str| {
            db.runs(&at(0), |w, _| w.find(&json!({ "name": "buy", "id": id })))
                .unwrap()["run"]["state"]
                .clone()
        };
        batch(&mut db, &work(json!({ "start": [flow("a"), flow("b")] }))).unwrap();
        // One at a time for one order.
        let first = lease(&mut db, 0);
        assert_eq!(
            first.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["a"]
        );
        let run = json!({ "id": first[0].id, "attempt": first[0].attempt });
        let nothing = batch(&mut db, &work(json!({ "run": run, "park": true })));
        assert_eq!(nothing.unwrap_err().kind, ErrorKind::MalformedCall);
        let waits = json!([
            { "step": "pause", "at": "2026-12-17T09:00:20Z" },
            { "step": "paid", "event": { "name": "paid", "match": { "id": "i1" } } },
        ]);
        batch(
            &mut db,
            &work(json!({ "run": run, "waits": waits, "park": true })),
        )
        .unwrap();
        assert_eq!(state(&mut db, "a"), "waiting");
        assert!(lease(&mut db, 0).is_empty());

        // Another invoice wakes nothing; this one does, with what it carries.
        let signal =
            |id: &str| work(json!({ "signal": [{ "name": "paid", "payload": { "id": id } }] }));
        batch(&mut db, &signal("i2")).unwrap();
        assert!(lease(&mut db, 0).is_empty());
        batch(&mut db, &signal("i1")).unwrap();
        let paid = lease(&mut db, 0);
        assert_eq!(
            paid[0].steps,
            [json!({ "name": "paid", "value": { "id": "i1" }, "kind": "event" })]
        );
        let run = json!({ "id": "a", "attempt": paid[0].attempt });
        batch(&mut db, &work(json!({ "run": run, "park": true }))).unwrap();
        assert!(lease(&mut db, 19).is_empty());
        let rested = lease(&mut db, 20);
        assert_eq!(rested[0].steps[1]["name"], "pause");

        // Its end gives the turn to the next of the order.
        let run = json!({ "id": "a", "attempt": rested[0].attempt });
        batch(
            &mut db,
            &work(json!({ "run": run, "end": true, "output": 1 })),
        )
        .unwrap();
        assert_eq!(state(&mut db, "a"), "done");
        assert_eq!(lease(&mut db, 20)[0].id, "b");
        let stop = json!({ "cancel": [{ "kind": "workflow", "name": "buy", "id": "b" }] });
        batch(&mut db, &work(stop)).unwrap();
        assert_eq!(state(&mut db, "b"), "cancelled");
    }

    #[test]
    fn an_approval_waits_for_those_asked_and_not_for_who_started() {
        let mut db = db(false);
        let work = |work: Value| json!({ "statements": [], "work": work });
        let flow = json!({ "id": "a", "kind": "workflow", "name": "spend", "input": null });
        batch(&mut db, &work(json!({ "start": [flow] }))).unwrap();
        let lease = |db: &mut Database, second: u32| {
            db.runs(&at(second), |w, now| w.lease(now, None, PARALLEL_RUNS))
                .unwrap()
        };
        let first = lease(&mut db, 0);
        let ask = |step: &str, need: i64| {
            json!({ "step": step, "at": "2026-12-17T09:00:30Z", "approval": {
                "title": "Buy", "show": { "amount": 5 }, "need": need,
                "to": [{ "person": "ada" }, { "person": "bob" }, { "team": "finance" }],
            } })
        };
        batch(
            &mut db,
            &work(json!({
                "run": { "id": "a", "attempt": first[0].attempt },
                "waits": [ask("chief", 2), ask("late", 1)],
                "park": true,
            })),
        )
        .unwrap();
        let member = |person: &str, team: &str| Member {
            person: person.into(),
            teams: vec![team.into()],
        };
        let list = |db: &mut Database, by: &Member| {
            let found = db.runs(&at(1), |w, _| w.approvals(by)).unwrap();
            found["approvals"].as_array().unwrap().clone()
        };
        let say = |db: &mut Database, second: u32, by: &Member, approved: bool| {
            let args = json!({ "run": "a", "step": "chief", "approved": approved });
            db.runs(&at(second), |w, now| w.answer_approval(&args, by, now))
        };
        // `batch` starts runs for ada.
        let (ada, bob) = (member("ada", "sales"), member("bob", "sales"));
        assert!(list(&mut db, &ada).is_empty());
        let own = say(&mut db, 1, &ada, true).unwrap_err();
        assert_eq!(own.kind, ErrorKind::PermissionDenied);
        let stranger = say(&mut db, 1, &member("eve", "sales"), true).unwrap_err();
        assert_eq!(stranger.kind, ErrorKind::PermissionDenied);
        assert_eq!(list(&mut db, &bob).len(), 2);
        let one = say(&mut db, 1, &bob, true).unwrap();
        assert_eq!(one, json!({ "status": "open", "missing": 1 }));
        let twice = say(&mut db, 1, &bob, true).unwrap_err();
        assert_eq!(twice.kind, ErrorKind::PreconditionFailed);
        assert_eq!(list(&mut db, &bob).len(), 1);
        assert!(lease(&mut db, 1).is_empty());
        let two = say(&mut db, 2, &member("cy", "finance"), true).unwrap();
        assert_eq!(two, json!({ "status": "approved", "missing": 0 }));

        let woken = lease(&mut db, 2);
        assert_eq!(woken[0].steps[0]["kind"], "approval");
        assert_eq!(woken[0].steps[0]["value"]["status"], "approved");
        assert_eq!(woken[0].steps[0]["value"]["answers"][1]["person"], "cy");
        let run = json!({ "id": "a", "attempt": woken[0].attempt });
        batch(&mut db, &work(json!({ "run": run, "park": true }))).unwrap();
        let expired = lease(&mut db, 30);
        assert_eq!(
            expired[0].steps[1]["value"],
            json!({ "status": "expired", "answers": [] })
        );
    }

    /// What relations, the trash and the history need of the engine, under the authorizer.
    #[test]
    fn keys_partial_indexes_and_host_triggers_work_for_the_app() {
        let migrations = vec![Migration {
            name: "0001".into(),
            sql: "CREATE TABLE parent (id TEXT PRIMARY KEY, email TEXT, deletedAt TEXT);
                  CREATE UNIQUE INDEX live ON parent (email) WHERE deletedAt IS NULL;
                  CREATE TABLE child (id TEXT PRIMARY KEY, parentId TEXT REFERENCES parent (id) ON DELETE CASCADE);
                  CREATE TABLE late (id TEXT, parentId TEXT REFERENCES parent (id) DEFERRABLE INITIALLY DEFERRED)"
                .into(),
        }];
        let history = HistoryRules::from([("child".to_owned(), Vec::new())]);
        let mut db = Database::open(
            None,
            "main",
            &migrations,
            &history,
            &RetainRules::new(),
            false,
        )
        .unwrap()
        .0;
        let run = |db: &mut Database, sql: &str| query(db, sql).map(|r| r["rows"].clone());
        let kind = |r: Result<Value, HostError>| r.unwrap_err().kind;
        run(&mut db, "INSERT INTO parent VALUES ('p1', 'a', NULL)").unwrap();
        run(&mut db, "INSERT INTO child VALUES ('c1', 'p1')").unwrap();
        let orphan = run(&mut db, "INSERT INTO child VALUES ('c2', 'nobody')");
        assert_eq!(kind(orphan), ErrorKind::ConstraintFailed);
        let twice = run(&mut db, "INSERT INTO parent VALUES ('p2', 'a', NULL)");
        assert_eq!(kind(twice), ErrorKind::ConstraintFailed);
        run(&mut db, "UPDATE parent SET deletedAt = 'x' WHERE id = 'p1'").unwrap();
        run(&mut db, "INSERT INTO parent VALUES ('p2', 'a', NULL)").unwrap();
        run(&mut db, "DELETE FROM parent WHERE id = 'p1'").unwrap();
        assert_eq!(
            run(&mut db, "SELECT kind, row, changes FROM _sf_history").unwrap(),
            json!([
                ["insert", "c1", "{}"],
                ["delete", "c1", "{\"parentId\":[\"p1\",null]}"]
            ])
        );
        // A key checked at the end refuses the batch and leaves no transaction open.
        let late = json!({ "statements": [{ "sql": "INSERT INTO late VALUES ('l', 'nobody')" }] });
        let clock = Clock::Fixed("2026-12-17T09:00:00Z".into());
        for _ in 0..2 {
            let error = db
                .batch(&late, &clock, clock.started(), None, Starter::default())
                .unwrap_err();
            assert_eq!(error.kind, ErrorKind::ConstraintFailed);
        }
    }

    /// A search index is on the tables a migration may change: it goes first, and comes back.
    #[test]
    fn a_migration_changes_a_searched_table() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("main.sqlite");
        let migration = |name: &str, sql: &str| Migration {
            name: name.into(),
            sql: sql.into(),
        };
        let mut migrations = vec![migration(
            "0001",
            "CREATE TABLE t (id TEXT PRIMARY KEY, title TEXT, old TEXT)",
        )];
        let clock = Clock::Fixed("2026-12-17T09:00:00Z".into());
        let find = |db: &mut Database, field: &str| {
            let args = json!({ "table": "t", "fields": { field: 1 }, "text": "bonjuor" });
            db.search(&args, &clock, clock.started(), None).unwrap()["hits"].clone()
        };
        let one = json!([{ "id": "a", "approximate": true }]);
        let mut db = Database::open(
            Some(&path),
            "main",
            &migrations,
            &HistoryRules::new(),
            &RetainRules::new(),
            false,
        )
        .unwrap()
        .0;
        query(&mut db, "INSERT INTO t VALUES ('a', 'x', 'Bonjour')").unwrap();
        assert_eq!(find(&mut db, "old"), one);
        drop(db);
        migrations.push(migration(
            "0002",
            "UPDATE t SET title = old; ALTER TABLE t DROP COLUMN old",
        ));
        let mut db = Database::open(
            Some(&path),
            "main",
            &migrations,
            &HistoryRules::new(),
            &RetainRules::new(),
            false,
        )
        .unwrap()
        .0;
        query(&mut db, "UPDATE t SET title = title || ' à tous'").unwrap();
        assert_eq!(find(&mut db, "title"), one);
    }

    #[test]
    fn a_custom_field_to_filter_fast_has_its_index() {
        let migrations = vec![Migration {
            name: "0001".into(),
            sql: "CREATE TABLE co (id TEXT PRIMARY KEY, custom TEXT NOT NULL DEFAULT '{}', createdAt TEXT)"
                .into(),
        }];
        let mut db = Database::open(
            None,
            "main",
            &migrations,
            &HistoryRules::new(),
            &RetainRules::new(),
            false,
        )
        .unwrap()
        .0;
        let define = |id: &str| {
            format!(
                "INSERT INTO _sf_field (id, \"table\", label, type, fast, position, createdAt) \
                 VALUES ('{id}', 'co', 'Staff', 'number', 1, 1, '')"
            )
        };
        let clock = Clock::Fixed("2026-12-24T09:00:00Z".into());
        let write = |db: &mut Database, sql: &str| {
            let args = json!({ "statements": [{ "sql": sql }] });
            db.batch(&args, &clock, clock.started(), None, Starter::default())
                .unwrap();
        };
        write(&mut db, &define("cf_abcd0123"));
        write(&mut db, &define("cf_''); --"));
        let plan =
            "EXPLAIN QUERY PLAN SELECT * FROM co WHERE \"co\".\"custom\" ->> '$.cf_abcd0123' = 3";
        let used = |db: &mut Database| query(db, plan).unwrap()["rows"].to_string();
        assert!(used(&mut db).contains("USING INDEX _sf_field_cf_abcd0123"));
        write(&mut db, "UPDATE _sf_field SET removedAt = '2026-12-24'");
        assert!(!used(&mut db).contains("_sf_field"));
    }

    #[test]
    fn a_changed_migration_is_refused() {
        let dir = std::env::temp_dir().join(format!("sf-host-mig-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("main.sqlite");
        let first = vec![Migration {
            name: "0001".into(),
            sql: "CREATE TABLE a (x)".into(),
        }];
        let (_, applied) = Database::open(
            Some(&path),
            "main",
            &first,
            &HistoryRules::new(),
            &RetainRules::new(),
            false,
        )
        .unwrap();
        assert_eq!(applied, vec!["0001".to_owned()]);
        let (_, again) = Database::open(
            Some(&path),
            "main",
            &first,
            &HistoryRules::new(),
            &RetainRules::new(),
            false,
        )
        .unwrap();
        assert!(again.is_empty());
        let changed = vec![Migration {
            name: "0001".into(),
            sql: "CREATE TABLE b (x)".into(),
        }];
        assert!(matches!(
            Database::open(
                Some(&path),
                "main",
                &changed,
                &HistoryRules::new(),
                &RetainRules::new(),
                false
            ),
            Err(MigrationError::Changed { .. })
        ));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
