//! The rows an app erased (`_sf_erased`, written with the deletion itself): putting an older copy
//! of a database back does not bring them back. `packages/host-core/src/erased.ts` does the same:
//! `fixtures/erased/replay.json` holds what both give.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use rusqlite::{Connection, params};
use serde_json::json;

/// One row erased: its table, its id, and when. Or a person erased, whom rows named: the table and
/// the field (`issues/assigneeId`), and the id of the person.
pub type Erased = (String, String, String);

/// Who the rows that named a person erased name now (`FORMER_MEMBER` of the SDK).
const FORMER: &str = "per_former";

const TABLE: &str = "CREATE TABLE IF NOT EXISTS _sf_erased (\"table\" TEXT NOT NULL, row TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (\"table\", row)) WITHOUT ROWID";

const HOLDS: &str = "CREATE TABLE IF NOT EXISTS _sf_hold (\"table\" TEXT NOT NULL, row TEXT NOT NULL, why TEXT NOT NULL,
  at TEXT NOT NULL, by TEXT NOT NULL, PRIMARY KEY (\"table\", row)) WITHOUT ROWID";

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
    // And the texts people wrote in these rows.
    if tables.contains("_sf_doc") {
        let theirs = "\"table\" = ?1 AND key IN (SELECT value FROM json_each(?2))";
        for (table, ids) in &family {
            all.execute(
                &format!(
                    "DELETE FROM _sf_doc_update WHERE (document, key) IN
                       (SELECT document, key FROM _sf_doc WHERE {theirs})"
                ),
                params![table, ids],
            )?;
            all.execute(
                &format!("DELETE FROM _sf_doc WHERE {theirs}"),
                params![table, ids],
            )?;
        }
    }
    rename(&all, &missing, &tables)?;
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

/// Puts a former member where the copy still names a person erased, alone or inside some JSON.
fn rename(
    conn: &Connection,
    missing: &[&Erased],
    tables: &BTreeSet<String>,
) -> rusqlite::Result<()> {
    let forget = |table: &str, field: &str, person: &str| {
        let (table, f) = (quote(table), quote(field));
        conn.execute(
            &format!(
                "UPDATE {table} SET {f} = CASE WHEN {f} = ?1 THEN ?2 ELSE replace({f}, ?3, ?4) END
                   WHERE {f} = ?1 OR instr({f}, ?3) > 0"
            ),
            params![
                person,
                FORMER,
                json!(person).to_string(),
                json!(FORMER).to_string()
            ],
        )
    };
    let mut named = Vec::new();
    for (place, person, _) in missing {
        let Some((table, field)) = place.split_once('/') else {
            continue;
        };
        let there: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
            [table, field],
            |row| row.get(0),
        )?;
        if there {
            named.push((table, field, person));
        }
    }
    if named.is_empty() {
        return Ok(());
    }
    // Without the row of `_sf_history_now` the triggers write nothing: they would keep the name.
    let history = tables.contains("_sf_history");
    if history {
        conn.execute_batch("DELETE FROM _sf_history_now")?;
    }
    for (table, field, person) in &named {
        forget(table, field, person)?;
    }
    if history {
        conn.execute_batch("INSERT INTO _sf_history_now (one, at) VALUES (1, '')")?;
        for person in named.iter().map(|n| n.2).collect::<BTreeSet<_>>() {
            for field in ["by", "changes"] {
                forget("_sf_history", field, person)?;
            }
        }
    }
    Ok(())
}

/// Puts in `copy` how long the tables of `live` keep their rows (`_sf_retain` of sf-host): an older
/// copy must not bring back a time an admin has changed since.
fn keep_retention(live: &Connection, copy: &Connection) -> rusqlite::Result<()> {
    if ![live, copy]
        .iter()
        .map(|conn| Ok(tables(conn)?.contains("_sf_retain")))
        .collect::<rusqlite::Result<Vec<bool>>>()?
        .into_iter()
        .all(|there| there)
    {
        return Ok(());
    }
    let mut rows =
        live.prepare("SELECT \"table\", field, declared, days, chosen FROM _sf_retain")?;
    let mut rows = rows.query([])?;
    while let Some(row) = rows.next()? {
        copy.execute(
            "INSERT OR REPLACE INTO _sf_retain (\"table\", field, declared, days, chosen)
               VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, i64>(4)?
            ],
        )?;
    }
    Ok(())
}

/// Puts in `copy` what an admin holds in `live` (`holds.rs` of sf-host): an older copy must not end a
/// hold. Its triggers go, for what was erased since goes from the copy too; the host makes them again
/// when it opens the database.
fn keep_holds(live: &Connection, copy: &Connection) -> rusqlite::Result<()> {
    let triggers: Vec<String> = copy
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND substr(name, 1, 9) = '_sf_hold_'")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    for name in triggers {
        copy.execute_batch(&format!("DROP TRIGGER {}", quote(&name)))?;
    }
    let there = |conn: &Connection| Ok::<_, rusqlite::Error>(tables(conn)?.contains("_sf_hold"));
    if there(copy)? {
        copy.execute("DELETE FROM _sf_hold", [])?;
    }
    if !there(live)? {
        return Ok(());
    }
    copy.execute_batch(HOLDS)?;
    let mut rows = live.prepare("SELECT \"table\", row, why, at, by FROM _sf_hold")?;
    let mut rows = rows.query([])?;
    while let Some(row) = rows.next()? {
        let cells: Vec<String> = (0..5).map(|i| row.get(i)).collect::<Result<_, _>>()?;
        copy.execute(
            "INSERT INTO _sf_hold (\"table\", row, why, at, by) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params_from_iter(cells),
        )?;
    }
    Ok(())
}

/// Erases in `copy`, an older copy of the database `live`, what was erased in `live` since, and
/// puts there how long its tables keep their rows and what is held. Both are files no server uses. How many rows of
/// the register were missing.
///
/// # Errors
/// When one of the two cannot be read or written.
pub fn erase_since(live: &Path, copy: &Path) -> rusqlite::Result<usize> {
    if !live.exists() {
        return Ok(0);
    }
    let live = Connection::open(live)?;
    let mut copy = Connection::open(copy)?;
    keep_retention(&live, &copy)?;
    keep_holds(&live, &copy)?;
    let erased = known(&live)?;
    if erased.is_empty() {
        return Ok(0);
    }
    again(&mut copy, &erased)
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
        conn.execute_batch(
            "CREATE TABLE _sf_history (\"table\" TEXT, row TEXT, by TEXT, changes TEXT);
             CREATE TABLE _sf_history_now (one INTEGER, at TEXT, by TEXT);
             INSERT INTO _sf_history_now VALUES (1, '', 'per_ada')",
        )
        .unwrap();
        for sql in list("tables") {
            conn.execute_batch(sql.as_str().unwrap()).unwrap();
        }
        for table in list("history") {
            for (event, row) in [("INSERT", "NEW"), ("UPDATE", "NEW"), ("DELETE", "OLD")] {
                conn.execute_batch(&format!(
                    "CREATE TRIGGER \"{event}_{0}\" AFTER {event} ON {0} BEGIN
                       INSERT INTO _sf_history SELECT '{0}', {row}.id, by, json_array({row}.id, by)
                         FROM _sf_history_now; END",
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
        let past = rows("SELECT \"table\", row, by, changes FROM _sf_history ORDER BY 1, 2, rowid");
        assert_eq!(past, case["past"]);
    }
}
