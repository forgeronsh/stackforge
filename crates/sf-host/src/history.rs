//! The history of the tables that ask for one: `SQLite` writes down itself what each write
//! changed, whoever makes it (an action, raw SQL, a cascade). The host makes the triggers from
//! the columns the table has once its migrations ran. `packages/host-core/src/history.ts` makes
//! the same ones: `fixtures/history/triggers.json` holds what both give.

use std::collections::BTreeMap;

use rusqlite::Connection;

/// The tables with a history, by name, each with the fields whose changes are not kept.
pub type HistoryRules = BTreeMap<String, Vec<String>>;

/// `_sf_history`: one row per write that changed something, `changes` as
/// `{ field: [before, after] }`. `_sf_history_now`: who writes and in which action, which the SDK
/// says before the writes of each batch.
pub(crate) const HISTORY_TABLES: &str =
    "CREATE TABLE IF NOT EXISTS _sf_history (id INTEGER PRIMARY KEY AUTOINCREMENT,
  \"table\" TEXT NOT NULL, row TEXT NOT NULL, at TEXT NOT NULL, by TEXT, action TEXT,
  kind TEXT NOT NULL, changes TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS _sf_history_row ON _sf_history (\"table\", row, id);
CREATE INDEX IF NOT EXISTS _sf_history_at ON _sf_history (\"table\", at);
CREATE TABLE IF NOT EXISTS _sf_history_now (one INTEGER PRIMARY KEY CHECK (one = 1), at TEXT NOT NULL,
  by TEXT, action TEXT);
INSERT OR IGNORE INTO _sf_history_now (one, at) VALUES (1, '')";

/// Kept by the framework: a change of these says nothing more.
const KEPT: &[&str] = &[
    "id",
    "createdAt",
    "updatedAt",
    "createdBy",
    "deletedAt",
    "deletedBy",
    "deletedWith",
];
/// Cloudflare allows 32 arguments to a function: the triggers are the same on both.
const GROUP: usize = 30;

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn text(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// What changed, as JSON; `after` gives the value a field has once written.
fn changes(fields: &[&String], after: impl Fn(&str) -> String) -> String {
    if fields.is_empty() {
        return "'{}'".to_owned();
    }
    let groups: Vec<String> = fields
        .chunks(GROUP)
        .map(|group| {
            let cells: Vec<String> = group
                .iter()
                .map(|f| format!("json_array({}, OLD.{}, {})", text(f), quote(f), after(f)))
                .collect();
            format!("json_array({})", cells.join(", "))
        })
        .collect();
    format!(
        "(SELECT json_group_object(v.value ->> 0, json_array(v.value -> 1, v.value -> 2)) \
         FROM json_each(json_array({})) AS g, json_each(g.value) AS v \
         WHERE v.value -> 1 IS NOT v.value -> 2)",
        groups.join(", ")
    )
}

fn trigger(event: &str, table: &str, row: &str, kind: &str, changed: &str) -> (String, String) {
    let name = format!("_sf_history_{}_{table}", event.to_lowercase());
    let sql = format!(
        "CREATE TRIGGER {} AFTER {event} ON {} BEGIN \
         INSERT INTO _sf_history (\"table\", row, at, by, action, kind, changes) \
         SELECT {}, {row}.\"id\", n.at, n.by, n.action, c.kind, c.changes \
         FROM (SELECT {kind} AS kind, {changed} AS changes) AS c, _sf_history_now AS n \
         WHERE c.kind <> 'update' OR c.changes <> '{{}}'; END",
        quote(&name),
        quote(table),
        text(table),
    );
    (name, sql)
}

/// The three triggers of a table, with their names.
fn triggers(table: &str, columns: &[String], except: &[String]) -> [(String, String); 3] {
    let fields: Vec<&String> = columns
        .iter()
        .filter(|c| !KEPT.contains(&c.as_str()) && !except.contains(c))
        .collect();
    let trash = ["deletedAt", "deletedWith"]
        .iter()
        .all(|wanted| columns.iter().any(|c| c == wanted));
    let moved = if trash {
        "CASE WHEN OLD.\"deletedAt\" IS NULL AND NEW.\"deletedAt\" IS NOT NULL THEN 'trash' \
         WHEN OLD.\"deletedAt\" IS NOT NULL AND NEW.\"deletedAt\" IS NULL THEN 'restore' ELSE 'update' END"
    } else {
        "'update'"
    };
    [
        trigger("INSERT", table, "NEW", "'insert'", "'{}'"),
        trigger(
            "UPDATE",
            table,
            "NEW",
            moved,
            &changes(&fields, |f| format!("NEW.{}", quote(f))),
        ),
        trigger(
            "DELETE",
            table,
            "OLD",
            "'delete'",
            &changes(&fields, |_| "NULL".to_owned()),
        ),
    ]
}

/// Takes the triggers away: a migration may change the columns they name.
pub(crate) fn forget(conn: &Connection) -> rusqlite::Result<()> {
    let names: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND substr(name, 1, 12) = '_sf_history_'")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    for name in names {
        conn.execute_batch(&format!("DROP TRIGGER {}", quote(&name)))?;
    }
    Ok(())
}

/// Makes the triggers of the tables that have a history, once the migrations ran.
pub(crate) fn keep(conn: &Connection, rules: &HistoryRules) -> rusqlite::Result<()> {
    for (table, except) in rules {
        // JSON cannot hold bytes: a column of BLOB is left out.
        let columns: Vec<String> = conn
            .prepare(
                "SELECT name FROM pragma_table_info(?1) WHERE upper(type) <> 'BLOB' ORDER BY cid",
            )?
            .query_map([table], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        if columns.is_empty() {
            continue;
        }
        for (_, sql) in triggers(table, &columns, except) {
            conn.execute_batch(&sql)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn the_triggers_are_those_of_host_core() {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/history/triggers.json"
        );
        let cases: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        let list = |v: &Value| -> Vec<String> { serde_json::from_value(v.clone()).unwrap() };
        assert!(!cases.is_empty());
        for case in cases {
            let made = triggers(
                case["table"].as_str().unwrap(),
                &list(&case["columns"]),
                &list(&case["except"]),
            );
            assert_eq!(made.len(), case["triggers"].as_object().unwrap().len());
            for (name, sql) in made {
                assert_eq!(case["triggers"][&name], sql, "{name}");
            }
        }
    }
}
