//! The rows an app erased (`_sf_erased`, written with the deletion itself): putting an older copy
//! of a database back does not bring them back. `packages/host-core/src/erased.ts` does the same:
//! `fixtures/erased/replay.json` holds what both give.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use rusqlite::{Connection, params};
use serde_json::json;

/// One row erased: its table, its id, and when.
pub type Erased = (String, String, String);

const TABLE: &str = "CREATE TABLE IF NOT EXISTS _sf_erased (\"table\" TEXT NOT NULL, row TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (\"table\", row)) WITHOUT ROWID";

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn tables(conn: &Connection) -> rusqlite::Result<BTreeSet<String>> {
    conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?
        .query_map([], |row| row.get(0))?
        .collect()
}

/// What was erased in this database so far.
fn known(conn: &Connection) -> rusqlite::Result<BTreeSet<Erased>> {
    if !tables(conn)?.contains("_sf_erased") {
        return Ok(BTreeSet::new());
    }
    conn.prepare("SELECT \"table\", row, at FROM _sf_erased")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect()
}

/// A column that points at the rows of a table.
struct Link {
    from: String,
    by: String,
    to: String,
    /// Those rows go with the one they point at, or cannot do without it.
    follows: bool,
}

fn links(conn: &Connection, tables: &BTreeSet<String>) -> rusqlite::Result<Vec<Link>> {
    let mut found = Vec::new();
    let mut keys = conn.prepare(
        "SELECT k.\"from\", k.\"table\", k.on_delete, c.\"notnull\" FROM pragma_foreign_key_list(?1) AS k
           JOIN pragma_table_info(?1) AS c ON c.name = k.\"from\"",
    )?;
    for from in tables {
        if from.starts_with("_sf_") || from.starts_with("sqlite_") {
            continue;
        }
        let of_table = keys.query_map([from], |row| {
            let (on_delete, needed): (String, bool) = (row.get(2)?, row.get(3)?);
            Ok(Link {
                from: from.clone(),
                by: row.get(0)?,
                to: row.get(1)?,
                follows: on_delete == "CASCADE" || (on_delete != "SET NULL" && needed),
            })
        })?;
        for link in of_table {
            found.push(link?);
        }
    }
    Ok(found)
}

/// Erases again, in `conn`, an older copy, the rows of `erased` it does not know as erased: with
/// what follows them, and what the history says of all these. A row of the copy that still points
/// at one lets go of it, or goes too when it cannot. How many of `erased` were to erase.
fn again(conn: &mut Connection, erased: &BTreeSet<Erased>) -> rusqlite::Result<usize> {
    let there = known(conn)?;
    let missing: Vec<&Erased> = erased.difference(&there).collect();
    if missing.is_empty() {
        return Ok(0);
    }
    // What is erased leaves the file too, not only the tables.
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON")?;
    let all = conn.transaction()?;
    // References are checked when the transaction ends.
    all.execute_batch("PRAGMA defer_foreign_keys = ON")?;
    all.execute_batch(TABLE)?;
    let tables = tables(&all)?;
    let links = links(&all, &tables)?;
    let mut family: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut queue: Vec<(String, BTreeSet<String>)> = Vec::new();
    let mut starts: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (table, row, at) in &missing {
        all.execute(
            "INSERT OR REPLACE INTO _sf_erased (\"table\", row, at) VALUES (?1, ?2, ?3)",
            params![table, row, at],
        )?;
        if tables.contains(table) {
            starts.entry(table.clone()).or_default().insert(row.clone());
        }
    }
    queue.extend(starts);
    while let Some((table, ids)) = queue.pop() {
        let seen = family.entry(table.clone()).or_default();
        let fresh: BTreeSet<String> = ids.difference(seen).cloned().collect();
        if fresh.is_empty() {
            continue;
        }
        seen.extend(fresh.iter().cloned());
        let ids = json!(fresh).to_string();
        for link in links.iter().filter(|link| link.to == table) {
            let (from, by) = (quote(&link.from), quote(&link.by));
            let pointing = format!("WHERE {by} IN (SELECT value FROM json_each(?1))");
            if link.follows {
                let rows = all
                    .prepare(&format!("SELECT \"id\" FROM {from} {pointing}"))?
                    .query_map([&ids], |row| row.get(0))?
                    .collect::<Result<_, _>>()?;
                queue.push((link.from.clone(), rows));
            } else {
                all.execute(&format!("UPDATE {from} SET {by} = NULL {pointing}"), [&ids])?;
            }
        }
    }
    let family: Vec<(String, String)> = family
        .into_iter()
        .map(|(table, ids)| (table, json!(ids).to_string()))
        .collect();
    for (table, ids) in &family {
        let from = quote(table);
        all.execute(
            &format!("DELETE FROM {from} WHERE \"id\" IN (SELECT value FROM json_each(?1))"),
            [ids],
        )?;
    }
    // Last, with what the deletion itself wrote there.
    if tables.contains("_sf_history") {
        for (table, ids) in &family {
            all.execute(
                "DELETE FROM _sf_history WHERE \"table\" = ?1
                   AND row IN (SELECT value FROM json_each(?2))",
                params![table, ids],
            )?;
        }
    }
    // The words of these rows, in the search indexes.
    if tables.contains("_sf_search") {
        let names: Vec<String> = all
            .prepare("SELECT name FROM _sf_search")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        for index in names.iter().map(|name| quote(name)) {
            all.execute_batch(&format!(
                "INSERT INTO {index} ({index}) VALUES ('optimize')"
            ))?;
        }
    }
    all.commit()?;
    Ok(missing.len())
}

/// Erases in `copy`, an older copy of the database `live`, what was erased in `live` since. Both
/// are files no server uses. How many rows of the register were missing.
///
/// # Errors
/// When one of the two cannot be read or written.
pub fn erase_since(live: &Path, copy: &Path) -> rusqlite::Result<usize> {
    if !live.exists() {
        return Ok(0);
    }
    let erased = known(&Connection::open(live)?)?;
    if erased.is_empty() {
        return Ok(0);
    }
    again(&mut Connection::open(copy)?, &erased)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn a_copy_put_back_is_left_as_host_core_leaves_it() {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/erased/replay.json"
        );
        let case: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        let list = |key: &str| case[key].as_array().unwrap().clone();
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(TABLE).unwrap();
        conn.execute_batch("CREATE TABLE _sf_history (\"table\" TEXT, row TEXT)")
            .unwrap();
        for sql in list("tables") {
            conn.execute_batch(sql.as_str().unwrap()).unwrap();
        }
        for table in list("history") {
            for (event, row) in [("INSERT", "NEW"), ("UPDATE", "NEW"), ("DELETE", "OLD")] {
                conn.execute_batch(&format!(
                    "CREATE TRIGGER \"{event}_{0}\" AFTER {event} ON {0} BEGIN
                       INSERT INTO _sf_history VALUES ('{0}', {row}.id); END",
                    table.as_str().unwrap()
                ))
                .unwrap();
            }
        }
        for sql in list("copy") {
            conn.execute_batch(sql.as_str().unwrap()).unwrap();
        }
        let erased = serde_json::from_value(case["erased"].clone()).unwrap();
        let count = again(&mut conn, &erased).unwrap();
        assert_eq!(json!(count), case["again"]);
        assert_eq!(again(&mut conn, &erased).unwrap(), 0);
        let rows = |sql: &str| -> Value {
            let mut found = conn.prepare(sql).unwrap();
            let width = found.column_count();
            let all = found.query_map([], |row| {
                (0..width)
                    .map(|i| row.get::<_, Option<String>>(i))
                    .collect::<Result<Vec<_>, _>>()
            });
            json!(all.unwrap().collect::<Result<Vec<_>, _>>().unwrap())
        };
        for (table, left) in case["left"].as_object().unwrap() {
            assert_eq!(
                &rows(&format!("SELECT * FROM {table} ORDER BY 1, 2")),
                left,
                "{table}"
            );
        }
        let past = rows("SELECT DISTINCT \"table\", row FROM _sf_history ORDER BY 1, 2");
        assert_eq!(past, case["past"]);
    }
}
