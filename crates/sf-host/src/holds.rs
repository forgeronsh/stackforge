//! What an admin holds, for a dispute say: nothing erases a row, or the rows that name a person,
//! while the hold lasts. `SQLite` refuses their deletion itself, whoever asks (an action, raw SQL,
//! the nightly work), and keeps aside what the history says of them. The triggers exist only while
//! there is a hold. `packages/host-core/src/holds.ts` makes the same ones:
//! `fixtures/holds/triggers.json` holds what both give.

use std::path::Path;

use rusqlite::{Connection, OptionalExtension as _, Transaction, TransactionBehavior, params};
use serde::Serialize;

/// `_sf_hold`: the rows held, and the people, whose "table" is empty. `_sf_hold_past`: the entries
/// of the history that were to go meanwhile, put back when the hold ends.
pub(crate) const HOLD_TABLES: &str =
    "CREATE TABLE IF NOT EXISTS _sf_hold (\"table\" TEXT NOT NULL, row TEXT NOT NULL, why TEXT NOT NULL,
  at TEXT NOT NULL, by TEXT NOT NULL, PRIMARY KEY (\"table\", row)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS _sf_hold_past (id INTEGER PRIMARY KEY, \"table\" TEXT NOT NULL,
  row TEXT NOT NULL, at TEXT NOT NULL, by TEXT, action TEXT, kind TEXT NOT NULL,
  changes TEXT NOT NULL)";

/// A row held, or a person when `table` is empty: why, since when, and who said so.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hold {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub table: String,
    /// The id of the row, or of the person.
    pub row: String,
    pub why: String,
    pub at: String,
    pub by: String,
}

impl Hold {
    /// Held from now on: a row, or a person with an empty `table`.
    #[must_use]
    pub fn now(table: &str, row: &str, why: &str, by: &str) -> Self {
        Self {
            table: table.to_owned(),
            row: row.to_owned(),
            why: why.to_owned(),
            at: jiff::Timestamp::now().to_string(),
            by: by.to_owned(),
        }
    }
}

/// What the deletion of a held row answers.
const REFUSED: &str = "This row is held by an admin: it cannot be erased.";
/// Who wrote a row does not make the row theirs.
const WRITERS: &[&str] = &["createdBy", "deletedBy"];
/// Cloudflare allows 32 arguments to a function: the triggers are the same on both.
const GROUP: usize = 30;

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn text(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// The two triggers of a table, with their names: its rows stay, and what the history says of them.
fn triggers(table: &str, columns: &[String]) -> [(String, String); 2] {
    let cells: Vec<&String> = columns
        .iter()
        .filter(|c| !WRITERS.contains(&c.as_str()))
        .collect();
    let named = |row: &str| {
        let groups: Vec<String> = cells
            .chunks(GROUP)
            .map(|group| {
                let cells: Vec<String> = group
                    .iter()
                    .map(|c| format!("{row}.{}", quote(c)))
                    .collect();
                format!("json_array({})", cells.join(", "))
            })
            .collect();
        format!(
            "json_each(json_array({})) AS g, json_each(g.value) AS v \
             WHERE (v.value = h.row OR instr(v.value, json_quote(h.row)) > 0)",
            groups.join(", ")
        )
    };
    let held = |id: &str, person: &str| {
        format!(
            "EXISTS (SELECT 1 FROM _sf_hold AS h WHERE (h.\"table\" = {} AND h.row = {id}) \
             OR (h.\"table\" = '' AND {person}))",
            text(table)
        )
    };
    let rows = format!("_sf_hold_rows_{table}");
    let past = format!("_sf_hold_past_{table}");
    let refuse = format!(
        "CREATE TRIGGER {} BEFORE DELETE ON {} WHEN {} BEGIN SELECT RAISE(ABORT, {}); END",
        quote(&rows),
        quote(table),
        held(
            "OLD.\"id\"",
            &format!("EXISTS (SELECT 1 FROM {})", named("OLD"))
        ),
        text(REFUSED),
    );
    let person = format!(
        "(instr(OLD.changes, h.row) > 0 OR EXISTS (SELECT 1 FROM {} AS r, {} AND r.\"id\" = OLD.row))",
        quote(table),
        named("r"),
    );
    let aside = format!(
        "CREATE TRIGGER {} BEFORE DELETE ON _sf_history WHEN OLD.\"table\" = {} AND {} \
         BEGIN INSERT OR REPLACE INTO _sf_hold_past (id, \"table\", row, at, by, action, kind, changes) \
         VALUES (OLD.id, OLD.\"table\", OLD.row, OLD.at, OLD.by, OLD.action, OLD.kind, OLD.changes); END",
        quote(&past),
        text(table),
        held("OLD.row", &person),
    );
    [(rows, refuse), (past, aside)]
}

/// Takes the triggers away: a migration may change the columns they name.
///
/// # Errors
/// When the database cannot be written.
pub fn drop_holds(conn: &Connection) -> rusqlite::Result<()> {
    let names: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND substr(name, 1, 9) = '_sf_hold_'")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    for name in names {
        conn.execute_batch(&format!("DROP TRIGGER {}", quote(&name)))?;
    }
    Ok(())
}

/// A table of the app itself: neither ours nor the storage's.
fn of_the_app(table: &str) -> bool {
    !["_sf_", "_cf_", "sqlite_"]
        .iter()
        .any(|p| table.starts_with(p))
}

/// Makes the triggers again, for the tables and the holds there are now.
pub(crate) fn keep(conn: &Connection) -> rusqlite::Result<()> {
    drop_holds(conn)?;
    // What was kept aside goes back first: the history forgets it in time once nothing holds it.
    conn.execute_batch(
        "INSERT OR IGNORE INTO _sf_history SELECT * FROM _sf_hold_past; DELETE FROM _sf_hold_past",
    )?;
    let any: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM _sf_hold)", [], |r| r.get(0))?;
    if !any {
        return Ok(());
    }
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    for table in tables.iter().filter(|table| of_the_app(table)) {
        // JSON cannot hold bytes: a column of BLOB is left out.
        let columns: Vec<String> = conn
            .prepare(
                "SELECT name FROM pragma_table_info(?1) WHERE upper(type) <> 'BLOB' ORDER BY cid",
            )?
            .query_map([table], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        if !columns.iter().any(|c| c == "id") {
            continue;
        }
        for (_, sql) in triggers(table, &columns) {
            conn.execute_batch(&sql)?;
        }
    }
    Ok(())
}

fn list(conn: &Connection) -> rusqlite::Result<Vec<Hold>> {
    let there: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = '_sf_hold')",
        [],
        |row| row.get(0),
    )?;
    if !there {
        return Ok(Vec::new());
    }
    conn.prepare("SELECT \"table\", row, why, at, by FROM _sf_hold ORDER BY at, 1, 2")?
        .query_map([], |row| {
            Ok(Hold {
                table: row.get(0)?,
                row: row.get(1)?,
                why: row.get(2)?,
                at: row.get(3)?,
                by: row.get(4)?,
            })
        })?
        .collect()
}

fn insert(conn: &Connection, hold: &Hold) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO _sf_hold (\"table\", row, why, at, by) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![hold.table, hold.row, hold.why, hold.at, hold.by],
    )?;
    Ok(())
}

/// Holds these in a database, and nothing else.
///
/// # Errors
/// When the database cannot be written.
pub fn put_holds(conn: &Connection, holds: &[Hold]) -> rusqlite::Result<()> {
    conn.execute_batch(HOLD_TABLES)?;
    conn.execute("DELETE FROM _sf_hold", [])?;
    for hold in holds {
        insert(conn, hold)?;
    }
    keep(conn)
}

/// The database of an app, which may be running.
fn beside(database: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(database)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(conn)
}

/// It takes its turn to write from the start: what begins by reading is refused at once, however
/// long it may wait, when the app writes meanwhile.
fn writing(conn: &mut Connection) -> rusqlite::Result<Transaction<'_>> {
    conn.transaction_with_behavior(TransactionBehavior::Immediate)
}

/// The rows held in a database, and the people (`table` is empty).
///
/// # Errors
/// When the database cannot be read.
pub fn holds(database: &Path) -> rusqlite::Result<Vec<Hold>> {
    if !database.exists() {
        return Ok(Vec::new());
    }
    list(&beside(database)?)
}

/// Holds a row; false when there is none such.
///
/// # Errors
/// When the database cannot be read or written.
pub fn hold_row(database: &Path, hold: &Hold) -> rusqlite::Result<bool> {
    if !database.exists() || !of_the_app(&hold.table) {
        return Ok(false);
    }
    let mut conn = beside(database)?;
    let all = writing(&mut conn)?;
    let known: bool = all.query_row(
        "SELECT EXISTS (SELECT 1 FROM pragma_table_info(?1) WHERE name = 'id')",
        [&hold.table],
        |row| row.get(0),
    )?;
    let there = known
        && all
            .query_row(
                &format!("SELECT 1 FROM {} WHERE \"id\" = ?1", quote(&hold.table)),
                [&hold.row],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
    if there {
        all.execute_batch(HOLD_TABLES)?;
        insert(&all, hold)?;
        keep(&all)?;
        all.commit()?;
    }
    Ok(there)
}

/// Holds a row no more; false when it was not held.
///
/// # Errors
/// When the database cannot be read or written.
pub fn release_row(database: &Path, table: &str, row: &str) -> rusqlite::Result<bool> {
    let mut held = holds(database)?;
    let before = held.len();
    held.retain(|h| h.table.is_empty() || h.table != table || h.row != row);
    if held.len() == before {
        return Ok(false);
    }
    let mut conn = beside(database)?;
    let all = writing(&mut conn)?;
    put_holds(&all, &held)?;
    all.commit()?;
    Ok(true)
}

/// Holds these people in a database, and no other.
///
/// # Errors
/// When the database cannot be read or written.
pub fn hold_people(database: &Path, people: &[Hold]) -> rusqlite::Result<()> {
    if !database.exists() {
        return Ok(());
    }
    let mut held = holds(database)?;
    let is_person = |h: &&Hold| h.table.is_empty();
    if held.iter().filter(is_person).eq(people.iter()) {
        return Ok(());
    }
    held.retain(|h| !h.table.is_empty());
    held.extend_from_slice(people);
    let mut conn = beside(database)?;
    let all = writing(&mut conn)?;
    put_holds(&all, &held)?;
    all.commit()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::HISTORY_TABLES;
    use serde_json::Value;

    #[test]
    fn the_triggers_are_those_of_host_core() {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/holds/triggers.json"
        );
        let cases: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let columns: Vec<String> = serde_json::from_value(case["columns"].clone()).unwrap();
            for (name, sql) in triggers(case["table"].as_str().unwrap(), &columns) {
                assert_eq!(case["triggers"][&name], sql, "{name}");
            }
        }
    }

    #[test]
    fn a_running_app_erases_nothing_that_is_held() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("main.sqlite");
        let app = Connection::open(&path).unwrap();
        app.execute_batch(HISTORY_TABLES).unwrap();
        app.execute_batch(
            "CREATE TABLE notes (id TEXT PRIMARY KEY, who TEXT, createdBy TEXT);
             INSERT INTO notes VALUES ('a', 'per_1', NULL), ('b', '[\"per_2\"]', NULL), ('c', NULL, 'per_2');
             INSERT INTO _sf_history (\"table\", row, at, kind, changes) VALUES ('notes', 'a', '', 'insert', '{}');",
        )
        .unwrap();
        let hold = |table: &str, row: &str| Hold {
            table: table.into(),
            row: row.into(),
            why: "a dispute".into(),
            at: "2026-12-25".into(),
            by: "admin".into(),
        };
        assert!(!hold_row(&path, &hold("notes", "none")).unwrap());
        assert!(!hold_row(&path, &hold("nothing", "a")).unwrap());
        assert!(hold_row(&path, &hold("notes", "a")).unwrap());
        hold_people(&path, &[hold("", "per_2")]).unwrap();
        assert_eq!(holds(&path).unwrap().len(), 2);
        for id in ["a", "b"] {
            let refused = app.execute("DELETE FROM notes WHERE id = ?1", [id]);
            assert!(refused.unwrap_err().to_string().contains("held"), "{id}");
        }
        app.execute("DELETE FROM notes WHERE id = 'c'", []).unwrap();
        app.execute("DELETE FROM _sf_history", []).unwrap();

        hold_people(&path, &[]).unwrap();
        assert_eq!(
            app.execute("DELETE FROM notes WHERE id = 'b'", []).unwrap(),
            1
        );
        assert!(release_row(&path, "notes", "a").unwrap());
        assert!(!release_row(&path, "notes", "a").unwrap());
        let past: i64 = app
            .query_row("SELECT count(*) FROM _sf_history", [], |r| r.get(0))
            .unwrap();
        assert_eq!(past, 1);
        assert_eq!(app.execute("DELETE FROM notes", []).unwrap(), 1);
    }

    #[test]
    fn a_hold_waits_for_the_app_that_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("main.sqlite");
        let app = Connection::open(&path).unwrap();
        app.execute_batch(&format!(
            "PRAGMA journal_mode = WAL; {HISTORY_TABLES}; {HOLD_TABLES}; BEGIN IMMEDIATE"
        ))
        .unwrap();
        let person = Hold::now("", "per_1", "a dispute", "admin");
        std::thread::scope(|scope| {
            let held = scope.spawn(|| hold_people(&path, std::slice::from_ref(&person)));
            std::thread::sleep(std::time::Duration::from_millis(200));
            app.execute_batch("COMMIT").unwrap();
            held.join().unwrap().unwrap();
        });
        assert_eq!(holds(&path).unwrap(), [person]);
    }
}
