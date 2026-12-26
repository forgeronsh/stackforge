//! How long the tables that ask for it keep their rows (`retain` of a table). The app declares a
//! time, an admin may choose another, and the SDK erases each night what is over.
//! `packages/host-core/src/retention.ts` does the same: `fixtures/retention/rules.json` holds what
//! both give.

use std::collections::BTreeMap;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension as _, params};
use serde::Serialize;

/// What each table declares: the field whose date counts, and the days after it.
pub type RetainRules = BTreeMap<String, (String, i64)>;

/// `declared`: the days the app asks for. `days`: those that apply, null for none. `chosen`: 1 when
/// an admin set them. A declared time that would erase rows at once does not apply by itself, for a
/// new version must not empty a table: it waits for an admin to say so.
pub(crate) const RETAIN_TABLE: &str =
    "CREATE TABLE IF NOT EXISTS _sf_retain (\"table\" TEXT PRIMARY KEY NOT NULL, field TEXT NOT NULL,
  declared INTEGER NOT NULL, days INTEGER, chosen INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID";

/// How long a table keeps its rows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Retention {
    pub table: String,
    /// The field whose date counts.
    pub after: String,
    pub declared: i64,
    /// The days that apply; none: its rows are kept.
    pub days: Option<i64>,
    /// An admin set them.
    pub chosen: bool,
    /// The rows the declared time would erase at once: it waits for an admin. 0: it does not wait.
    pub waiting: i64,
}

/// How long an admin has a table keep its rows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kept {
    Days(i64),
    Forever,
    /// What the app asks.
    Declared,
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Writes down what the live version declares, once its migrations ran.
pub(crate) fn keep(conn: &Connection, rules: &RetainRules) -> rusqlite::Result<()> {
    let mut known = Vec::new();
    for (table, (field, days)) in rules {
        let there: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
            [table, field],
            |row| row.get(0),
        )?;
        if there {
            known.push((table, field, days));
        }
    }
    let names: Vec<&String> = known.iter().map(|(table, ..)| *table).collect();
    conn.execute(
        "DELETE FROM _sf_retain WHERE \"table\" NOT IN (SELECT value FROM json_each(?1))",
        [serde_json::json!(names).to_string()],
    )?;
    // Days counted from another date are another rule: what applied before says nothing of it.
    for (table, field, days) in known {
        conn.execute(
            "INSERT INTO _sf_retain (\"table\", field, declared) VALUES (?1, ?2, ?3)
               ON CONFLICT (\"table\") DO UPDATE SET declared = excluded.declared,
                 field = excluded.field,
                 days = CASE WHEN field = excluded.field THEN days END,
                 chosen = CASE WHEN field = excluded.field THEN chosen ELSE 0 END",
            params![table, field, days],
        )?;
    }
    Ok(())
}

/// The rows of a table that are over after so many days.
fn over(
    conn: &Connection,
    table: &str,
    field: &str,
    days: i64,
    now: jiff::Timestamp,
) -> rusqlite::Result<i64> {
    let hours = jiff::SignedDuration::from_hours(days.saturating_mul(24));
    let Ok(before) = now.checked_sub(hours) else {
        return Ok(0);
    };
    let f = quote(field);
    conn.query_row(
        &format!(
            "SELECT count(*) FROM {} WHERE {f} > '' AND {f} <= ?1",
            quote(table)
        ),
        [before.strftime("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()],
        |row| row.get(0),
    )
}

fn view(conn: &Connection, now: jiff::Timestamp) -> rusqlite::Result<Vec<Retention>> {
    let there: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = '_sf_retain')",
        [],
        |row| row.get(0),
    )?;
    if !there {
        return Ok(Vec::new());
    }
    let mut all = conn
        .prepare("SELECT \"table\", field, declared, days, chosen FROM _sf_retain ORDER BY 1")?
        .query_map([], |row| {
            Ok(Retention {
                table: row.get(0)?,
                after: row.get(1)?,
                declared: row.get(2)?,
                days: row.get(3)?,
                chosen: row.get(4)?,
                waiting: 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for one in all.iter_mut().filter(|one| !one.chosen) {
        if one.days.is_none_or(|days| one.declared < days) {
            one.waiting = over(conn, &one.table, &one.after, one.declared, now)?;
        }
        if one.waiting == 0 {
            one.days = Some(one.declared);
        }
    }
    Ok(all)
}

fn set(
    conn: &Connection,
    table: &str,
    kept: Kept,
    sure: bool,
    now: jiff::Timestamp,
) -> rusqlite::Result<Option<i64>> {
    let row: Option<(String, i64)> = conn
        .query_row(
            "SELECT field, declared FROM _sf_retain WHERE \"table\" = ?1",
            [table],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((field, declared)) = row else {
        return Ok(None);
    };
    let days = match kept {
        Kept::Days(days) => Some(days),
        Kept::Forever => None,
        Kept::Declared => Some(declared),
    };
    let gone = match days {
        Some(days) => over(conn, table, &field, days, now)?,
        None => 0,
    };
    if gone == 0 || sure {
        conn.execute(
            "UPDATE _sf_retain SET days = ?1, chosen = ?2 WHERE \"table\" = ?3",
            params![days, kept != Kept::Declared, table],
        )?;
    }
    Ok(Some(gone))
}

/// The database of an app, which may be running.
fn beside(database: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(database)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(conn)
}

/// How long each table of a database that says so keeps its rows.
///
/// # Errors
/// When the database cannot be read.
pub fn retention(database: &Path) -> rusqlite::Result<Vec<Retention>> {
    if !database.exists() {
        return Ok(Vec::new());
    }
    view(&beside(database)?, jiff::Timestamp::now())
}

/// Sets how long a table keeps its rows. Gives how many are over, so go the next night; `None` when
/// the table declares nothing. Unless `sure`, nothing is set when some are.
///
/// # Errors
/// When the database cannot be read or written.
pub fn set_retention(
    database: &Path,
    table: &str,
    kept: Kept,
    sure: bool,
) -> rusqlite::Result<Option<i64>> {
    if !database.exists() {
        return Ok(None);
    }
    set(
        &beside(database)?,
        table,
        kept,
        sure,
        jiff::Timestamp::now(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn tables_keep_their_rows_as_long_as_with_host_core() {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/retention/rules.json"
        );
        let case: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        let now: jiff::Timestamp = case["now"].as_str().unwrap().parse().unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(RETAIN_TABLE).unwrap();
        for sql in case["tables"].as_array().unwrap() {
            conn.execute_batch(sql.as_str().unwrap()).unwrap();
        }
        for step in case["steps"].as_array().unwrap() {
            if let Some(rules) = step.get("keep").and_then(Value::as_object) {
                let rules = rules.iter().map(|(table, rule)| {
                    let after = rule["after"].as_str().unwrap_or("createdAt").to_owned();
                    (table.clone(), (after, rule["days"].as_i64().unwrap()))
                });
                keep(&conn, &rules.collect()).unwrap();
            }
            if let Some(given) = step.get("set") {
                let kept = match &given[1] {
                    Value::Null => Kept::Forever,
                    Value::String(_) => Kept::Declared,
                    days => Kept::Days(days.as_i64().unwrap()),
                };
                let sure = given[2].as_bool().unwrap();
                let gone = set(&conn, given[0].as_str().unwrap(), kept, sure, now).unwrap();
                assert_eq!(json!(gone), step["gives"], "{given}");
            }
            if let Some(expected) = step.get("view") {
                assert_eq!(&json!(view(&conn, now).unwrap()), expected);
            }
        }
    }
}
