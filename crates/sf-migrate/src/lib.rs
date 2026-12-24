//! The rules of an update that installs itself.
//!
//! An instance of an app updates on its own (D-054): a new version's migrations must leave the
//! data and the schema the previous version reads untouched, so that the previous code still runs
//! on the new schema. Going back is then a code switch, with no data lost. A migration may only
//! add: tables, nullable columns or columns with a default, plain indexes, rows.
//!
//! The check runs the migrations, file after file, on an empty in-memory SQLite: the same engine
//! as the host, not a second SQL grammar. SQLite's authorizer says what each statement does
//! (writes, deletes, pragmas, transactions) and the schema before and after it says what changed
//! (a table or a column gone, renamed, a NOT NULL column without default, a unique index). What a
//! file created itself, it may still change: each file is checked against what the files before
//! it built, which is what an instance already holds when it reaches that file.
//!
//! A destructive migration is still possible, never automatic: it says so in a comment line
//! (`-- stackforge: destructive <why>`), and the version waits for a person to confirm (C7,
//! `waiting-confirmation`). The build (sf-analyze) and the installers run the same [`check`].

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};

use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::{Batch, Connection, fallible_iterator::FallibleIterator};

pub mod codes;
pub mod contracts;

/// The comment that marks a migration as destructive on purpose.
pub const DESTRUCTIVE_MARK: &str = "-- stackforge: destructive";

/// The host's own table: a migration never touches it.
const HOST_TABLE: &str = "_stackforge_migrations";

/// A migration of the bundle: `migrations/<timestamp>_<name>.sql` and its text.
#[derive(Clone, Copy, Debug)]
pub struct Migration<'a> {
    pub name: &'a str,
    pub sql: &'a str,
}

/// A byte range of a migration's text.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

/// One thing a migration does that an update must not do on its own.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Finding {
    /// An SF code of [`codes`].
    pub code: &'static str,
    /// The statement, in the migration's text; none for the whole file.
    pub span: Option<Span>,
    pub message: String,
    /// What to do instead.
    pub help: Option<&'static str>,
}

/// What one migration file does to an instance that holds the files before it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FileCheck {
    pub name: String,
    /// The reason after [`DESTRUCTIVE_MARK`], when the file carries it.
    pub declared: Option<String>,
    /// What the file removes or changes for good, in words (`drops column deals.stage`): the
    /// `effects` of C7's pending migration.
    pub effects: Vec<String>,
    pub findings: Vec<Finding>,
}

impl FileCheck {
    /// Declared destructive and does something destructive: a person confirms it (C7).
    pub fn needs_confirmation(&self) -> bool {
        self.declared.is_some() && !self.effects.is_empty()
    }
}

/// How a set of migrations may reach an instance.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Only additions: the instance updates on its own, and going back keeps the data.
    Automatic,
    /// A migration says it is destructive: the version waits for a confirmation.
    NeedsConfirmation,
    /// A migration breaks a rule: the build stops.
    Refused,
}

/// The checks of every file, in order.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub files: Vec<FileCheck>,
}

impl Report {
    pub fn verdict(&self) -> Verdict {
        let refused = self
            .files
            .iter()
            .flat_map(|f| &f.findings)
            .any(|f| codes::is_error(f.code));
        if refused {
            Verdict::Refused
        } else if self.files.iter().any(FileCheck::needs_confirmation) {
            Verdict::NeedsConfirmation
        } else {
            Verdict::Automatic
        }
    }
}

/// The check could not run at all: SQLite itself failed, not a migration.
#[derive(Debug, thiserror::Error)]
#[error("the migration check could not open SQLite: {0}")]
pub struct CheckError(#[from] rusqlite::Error);

/// Checks every migration against what the ones before it built (the build's check).
pub fn check(migrations: &[Migration<'_>]) -> Result<Report, CheckError> {
    check_update(&[], migrations)
}

/// Checks the migrations an update brings (`pending`) on the schema the instance holds
/// (`applied`, run without checks): the installer's check.
pub fn check_update(
    applied: &[Migration<'_>],
    pending: &[Migration<'_>],
) -> Result<Report, CheckError> {
    let mut run = Run::open()?;
    for migration in applied {
        // Already on the instance: only the schema it left matters. A failure is the host's
        // to report (the migration changed since, or never applied).
        let _ignored: Result<(), rusqlite::Error> = run.conn.execute_batch(migration.sql);
    }
    let mut report = Report::default();
    for migration in pending {
        report.files.push(run.file(migration)?);
    }
    Ok(report)
}

/// An authorizer event, owned.
#[derive(Clone, Debug)]
enum Event {
    Delete(String),
    Update(String, String),
    Alter(String),
    /// A statement the host runs itself: pragma, transaction, attach, temp object, host table.
    Host(String),
}

/// The schema of the database at one moment.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Schema {
    /// Table name -> columns, in order.
    tables: BTreeMap<String, Vec<Column>>,
    /// Index name -> (table, unique).
    indexes: BTreeMap<String, (String, bool)>,
    /// Trigger name -> table.
    triggers: BTreeMap<String, String>,
    views: BTreeSet<String>,
    /// Table name -> its CREATE statement, to read again only the tables that changed.
    sql: BTreeMap<String, String>,
    /// SQLite's schema cookie: unchanged, the schema is the same.
    version: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Column {
    name: String,
    not_null: bool,
    has_default: bool,
}

struct Run {
    conn: Connection,
    recording: Arc<AtomicBool>,
    events: Receiver<Event>,
}

impl Run {
    fn open() -> Result<Self, CheckError> {
        let mut conn = Connection::open_in_memory()?;
        let recording = Arc::new(AtomicBool::new(false));
        let (tx, events) = mpsc::channel();
        let flag = Arc::clone(&recording);
        conn.authorizer(Some(move |ctx: AuthContext<'_>| {
            if flag.load(Ordering::Relaxed) {
                record(&ctx, &tx);
            }
            Authorization::Allow
        }))?;
        Ok(Self {
            conn,
            recording,
            events,
        })
    }

    fn file(&mut self, migration: &Migration<'_>) -> Result<FileCheck, CheckError> {
        let mut out = FileCheck {
            name: migration.name.to_owned(),
            declared: declared(migration.sql),
            ..FileCheck::default()
        };
        let start = schema_of(&self.conn, &Schema::default())?;
        let mut before = start.clone();
        let mut findings = Vec::new();
        let mut cursor = 0;
        let mut batch = Batch::new(&self.conn, migration.sql);
        loop {
            let _stale: Vec<Event> = self.events.try_iter().collect();
            self.recording.store(true, Ordering::Relaxed);
            let next = batch.next();
            let mut statement = match next {
                Ok(Some(statement)) => statement,
                Ok(None) => {
                    self.recording.store(false, Ordering::Relaxed);
                    break;
                }
                Err(error) => {
                    self.recording.store(false, Ordering::Relaxed);
                    findings.push(failed(None, &error));
                    break;
                }
            };
            let span = locate(migration.sql, &mut cursor, statement.expanded_sql());
            let result = statement.raw_execute();
            self.recording.store(false, Ordering::Relaxed);
            drop(statement);
            let events: Vec<Event> = self.events.try_iter().collect();
            match result {
                Ok(_) | Err(rusqlite::Error::ExecuteReturnedResults) => {}
                Err(error) => {
                    findings.push(failed(span, &error));
                    continue;
                }
            }
            let after = schema_of(&self.conn, &before)?;
            judge(
                &start,
                &before,
                &after,
                &events,
                span,
                &mut findings,
                &mut out.effects,
            );
            before = after;
        }
        out.findings = if out.declared.is_some() {
            confirmable(findings, &out.effects)
        } else {
            findings
        };
        Ok(out)
    }
}

/// The reason after the mark, or an empty one; `None` without the mark.
fn declared(sql: &str) -> Option<String> {
    sql.lines().map(str::trim).find_map(|line| {
        let rest = line.strip_prefix(DESTRUCTIVE_MARK)?;
        Some(rest.trim().trim_start_matches(':').trim().to_owned())
    })
}

/// Where a statement is in the file: SQLite gives its text back, we find it after the last one.
fn locate(sql: &str, cursor: &mut usize, text: Option<String>) -> Option<Span> {
    let text = text?;
    let rest = sql.get(*cursor..)?;
    let at = rest.find(text.trim())? + *cursor;
    let end = at + text.trim().len();
    *cursor = end;
    Some(Span { start: at, end })
}

fn failed(span: Option<Span>, error: &rusqlite::Error) -> Finding {
    Finding {
        code: codes::DOES_NOT_APPLY,
        span,
        message: format!("this statement fails on SQLite: {error}"),
        help: Some("run `stackforge dev` to try the migrations on a fresh database"),
    }
}

fn record(ctx: &AuthContext<'_>, tx: &Sender<Event>) {
    // Statements run by a trigger or a view are judged where the trigger or view is created.
    if ctx.accessor.is_some() {
        return;
    }
    let event = match ctx.action {
        AuthAction::Delete { table_name } if !internal(table_name) => {
            Event::Delete(table_name.to_owned())
        }
        AuthAction::Update {
            table_name,
            column_name,
        } if !internal(table_name) => Event::Update(table_name.to_owned(), column_name.to_owned()),
        AuthAction::Insert { table_name } if table_name == HOST_TABLE => {
            Event::Host(format!("writes the host's table {HOST_TABLE}"))
        }
        AuthAction::AlterTable { table_name, .. } => Event::Alter(table_name.to_owned()),
        AuthAction::Pragma { pragma_name, .. } => Event::Host(format!("PRAGMA {pragma_name}")),
        AuthAction::Transaction { operation } => {
            Event::Host(format!("a transaction statement ({operation:?})"))
        }
        AuthAction::Savepoint { operation, .. } => {
            Event::Host(format!("a savepoint ({operation:?})"))
        }
        AuthAction::Attach { .. } => Event::Host("ATTACH".to_owned()),
        AuthAction::Detach { .. } => Event::Host("DETACH".to_owned()),
        AuthAction::CreateTempIndex { .. }
        | AuthAction::CreateTempTable { .. }
        | AuthAction::CreateTempTrigger { .. }
        | AuthAction::CreateTempView { .. } => Event::Host("a TEMP object".to_owned()),
        _ => return,
    };
    let _gone: Result<(), mpsc::SendError<Event>> = tx.send(event);
}

/// SQLite's own tables, written by every schema change.
fn internal(table: &str) -> bool {
    table.starts_with("sqlite_")
}

/// The schema now; the tables whose statement did not change since `previous` are copied.
fn schema_of(conn: &Connection, previous: &Schema) -> Result<Schema, rusqlite::Error> {
    let version: i64 = conn.query_row("PRAGMA schema_version", [], |r| r.get(0))?;
    if version == previous.version && version != 0 {
        return Ok(previous.clone());
    }
    let mut schema = Schema {
        version,
        ..Schema::default()
    };
    let mut objects = conn.prepare_cached(
        "SELECT type, name, tbl_name, coalesce(sql, '') FROM sqlite_schema WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    )?;
    let rows = objects.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    })?;
    let mut tables = Vec::new();
    for row in rows {
        let (kind, name, table, sql) = row?;
        match kind.as_str() {
            "table" => {
                schema.sql.insert(name.clone(), sql);
                tables.push(name);
            }
            "index" => {
                schema.indexes.insert(name, (table, false));
            }
            "trigger" => {
                schema.triggers.insert(name, table);
            }
            "view" => {
                schema.views.insert(name);
            }
            _ => {}
        }
    }
    let mut columns = conn.prepare_cached(
        "SELECT name, \"notnull\", dflt_value IS NOT NULL, pk FROM pragma_table_info(?1)",
    )?;
    let mut indexes = conn.prepare_cached("SELECT name, \"unique\" FROM pragma_index_list(?1)")?;
    for table in tables {
        if let Some(cols) = previous
            .tables
            .get(&table)
            .filter(|_| previous.sql.get(&table) == schema.sql.get(&table))
        {
            // Same statement, same columns; its indexes are read below with the rest.
            schema.tables.insert(table.clone(), cols.clone());
        } else {
            let cols = columns
                .query_map([&table], |r| {
                    Ok(Column {
                        name: r.get(0)?,
                        // A primary key column is NOT NULL only if it says so; it gets its value
                        // from the insert anyway.
                        not_null: r.get::<_, bool>(1)? && r.get::<_, i64>(3)? == 0,
                        has_default: r.get(2)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            schema.tables.insert(table.clone(), cols);
        }
        let uniques = indexes
            .query_map([&table], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (index, unique) in uniques {
            // Indexes of UNIQUE and PRIMARY KEY constraints are not in sqlite_schema by name.
            schema.indexes.insert(index, (table.clone(), unique));
        }
    }
    Ok(schema)
}

/// What one statement did, against the schema at the start of the file (`start`), which is what
/// the previous version reads.
fn judge(
    start: &Schema,
    before: &Schema,
    after: &Schema,
    events: &[Event],
    span: Option<Span>,
    findings: &mut Vec<Finding>,
    effects: &mut Vec<String>,
) {
    let mut push = |code: &'static str, message: String, help: &'static str, effect: bool| {
        if effect {
            effects.push(message.clone());
        }
        findings.push(Finding {
            code,
            span,
            message,
            help: Some(help),
        });
    };
    let altered: BTreeSet<&str> = events
        .iter()
        .filter_map(|e| match e {
            Event::Alter(t) => Some(t.as_str()),
            _ => None,
        })
        .collect();

    // Tables of the previous version that this statement removed or renamed.
    let created: Vec<&String> = after
        .tables
        .keys()
        .filter(|t| !before.tables.contains_key(*t))
        .collect();
    for table in before.tables.keys() {
        if after.tables.contains_key(table) || !start.tables.contains_key(table) {
            continue;
        }
        match created.first() {
            Some(new) if altered.contains(table.as_str()) => push(
                codes::BREAKS_PREVIOUS,
                format!("renames table {table} to {new}"),
                "keep the table and add what is new beside it: the previous version still reads it",
                true,
            ),
            _ => push(
                codes::DROPS,
                format!("drops table {table}"),
                "stop using the table in the code and leave it in place; removing data is a destructive migration a person confirms",
                true,
            ),
        }
    }

    // Columns of the previous version's tables.
    for (table, columns) in &before.tables {
        let (Some(old), Some(now)) = (start.tables.get(table), after.tables.get(table)) else {
            continue;
        };
        let removed: Vec<&Column> = columns
            .iter()
            .filter(|c| old.iter().any(|o| o.name == c.name))
            .filter(|c| !now.iter().any(|n| n.name == c.name))
            .collect();
        let added: Vec<&Column> = now
            .iter()
            .filter(|c| !columns.iter().any(|b| b.name == c.name))
            .collect();
        for column in &removed {
            if removed.len() == 1 && added.len() == 1 && now.len() == columns.len() {
                let new = added.first().map_or("", |c| c.name.as_str());
                push(
                    codes::BREAKS_PREVIOUS,
                    format!("renames column {table}.{} to {table}.{new}", column.name),
                    "add the new column, write both, and leave the old one: the previous version still reads it",
                    true,
                );
            } else {
                push(
                    codes::DROPS,
                    format!("drops column {table}.{}", column.name),
                    "stop using the column in the code and leave it in place, nullable; removing data is a destructive migration a person confirms",
                    true,
                );
            }
        }
        if removed.is_empty() {
            for column in added.iter().filter(|c| c.not_null && !c.has_default) {
                push(
                    codes::NOT_NULL_WITHOUT_DEFAULT,
                    format!(
                        "adds column {table}.{} NOT NULL without a default",
                        column.name
                    ),
                    "give the column a DEFAULT, or make it nullable and fill it from the code: the previous version inserts rows without it",
                    false,
                );
            }
        }
    }

    for (table, sql) in &after.sql {
        if deferred_key(sql) && !before.sql.get(table).is_some_and(|s| deferred_key(s)) {
            push(
                codes::DEFERRED_KEY,
                format!("checks a foreign key of {table} only when the transaction ends"),
                "leave DEFERRABLE INITIALLY DEFERRED out: on Forgeron Cloud a wrong key found that late restarts the database instead of giving an error; write the row pointed at first",
                false,
            );
        }
    }

    // Unique indexes on the previous version's tables refuse rows it may write.
    for (index, (table, unique)) in &after.indexes {
        if *unique && !before.indexes.contains_key(index) && start.tables.contains_key(table) {
            push(
                codes::UNIQUE_ON_EXISTING,
                format!("adds unique index {index} on {table}"),
                "rows already there may repeat, and the previous version may write repeats: check uniqueness in the code, or declare the migration destructive",
                true,
            );
        }
    }
    for (index, (table, _)) in &before.indexes {
        if start.indexes.contains_key(index)
            && !after.indexes.contains_key(index)
            && after.tables.contains_key(table)
        {
            push(
                codes::DROPS_INDEX_OR_TRIGGER,
                format!("drops index {index} of {table}"),
                "the previous version's queries may slow down; keep it until no version uses it",
                false,
            );
        }
    }
    for (trigger, table) in &after.triggers {
        if !before.triggers.contains_key(trigger) && start.tables.contains_key(table) {
            push(
                codes::TRIGGER_ON_EXISTING,
                format!("adds trigger {trigger} on {table}"),
                "a trigger runs for the previous version's writes too: make sure it accepts them",
                false,
            );
        }
    }
    for (trigger, table) in &before.triggers {
        if start.triggers.contains_key(trigger)
            && !after.triggers.contains_key(trigger)
            && after.tables.contains_key(table)
        {
            push(
                codes::DROPS_INDEX_OR_TRIGGER,
                format!("drops trigger {trigger} of {table}"),
                "the previous version may count on what the trigger does; keep it until no version needs it",
                false,
            );
        }
    }
    for view in &before.views {
        if start.views.contains(view) && !after.views.contains(view) {
            push(
                codes::BREAKS_PREVIOUS,
                format!("removes view {view}"),
                "keep the view: the previous version may read it",
                true,
            );
        }
    }

    // What the statement wrote.
    let mut seen = BTreeSet::new();
    for event in events {
        match event {
            Event::Delete(table)
                if start.tables.contains_key(table) && after.tables.contains_key(table) =>
            {
                if seen.insert(format!("delete {table}")) {
                    push(
                        codes::OVERWRITES_ROWS,
                        format!("deletes rows of {table}"),
                        "a migration only adds; clean data up from the app, where a person can undo it",
                        true,
                    );
                }
            }
            Event::Update(table, column) => {
                let existed = start
                    .tables
                    .get(table)
                    .is_some_and(|cols| cols.iter().any(|c| &c.name == column));
                if existed && seen.insert(format!("update {table}.{column}")) {
                    push(
                        codes::OVERWRITES_ROWS,
                        format!("overwrites {table}.{column}"),
                        "fill a new column instead, and switch the code to it: the old values stay for the previous version",
                        true,
                    );
                }
            }
            Event::Host(what) => {
                if seen.insert(what.clone()) {
                    push(
                        codes::HOST_STATEMENT,
                        format!("runs {what}"),
                        "the host runs each migration in its own transaction, with its settings: leave this statement out",
                        false,
                    );
                }
            }
            Event::Delete(_) | Event::Alter(_) => {}
        }
    }
}

/// Whether a CREATE TABLE says `INITIALLY DEFERRED`: SQLite tells it nowhere else.
fn deferred_key(sql: &str) -> bool {
    let mut previous = String::new();
    let mut rest = sql;
    while let Some(first) = rest.chars().next() {
        let length = match first {
            '\'' | '"' | '`' => closed(rest, first),
            '[' => closed(rest, ']'),
            '-' if rest.starts_with("--") => rest.find('\n'),
            '/' if rest.starts_with("/*") => rest.find("*/").map(|at| at + 2),
            c if c.is_alphanumeric() || c == '_' => {
                rest.find(|c: char| !c.is_alphanumeric() && c != '_')
            }
            c if c.is_whitespace() => {
                rest = rest.trim_start();
                continue;
            }
            c => Some(c.len_utf8()),
        }
        .unwrap_or(rest.len());
        let (token, after) = rest.split_at_checked(length).unwrap_or((rest, ""));
        rest = after;
        if token.starts_with("--") || token.starts_with("/*") {
            continue;
        }
        if previous == "INITIALLY" && token.eq_ignore_ascii_case("DEFERRED") {
            return true;
        }
        previous = token.to_ascii_uppercase();
    }
    false
}

/// The length of a quoted text, its quotes included.
fn closed(text: &str, quote: char) -> Option<usize> {
    let inside = text.get(1..)?;
    inside.find(quote).map(|at| at + 2)
}

/// A file marked destructive: what breaks the previous version becomes one warning that lists it,
/// and the version waits for a confirmation. Errors that no confirmation fixes stay.
fn confirmable(findings: Vec<Finding>, effects: &[String]) -> Vec<Finding> {
    let mut kept: Vec<Finding> = findings
        .into_iter()
        .filter(|f| !codes::is_confirmable(f.code))
        .collect();
    if !effects.is_empty() {
        kept.push(Finding {
            code: codes::DECLARED_DESTRUCTIVE,
            span: None,
            message: format!(
                "this migration is destructive ({}): the update waits for a person to confirm it",
                effects.join("; ")
            ),
            help: Some(
                "a version without destructive migration installs itself; keep this for data that must go",
            ),
        });
    }
    kept
}
