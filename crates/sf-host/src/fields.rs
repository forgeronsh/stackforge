//! The custom fields of the tables that take some (`customFields: true`): their definitions are
//! the rows of `_sf_field`, which the SDK writes, and their values a JSON column of the table,
//! `custom`. An app cannot change its schema, so the host keeps the indexes of the fields to
//! filter fast. `packages/host-core/src/fields.ts` does the same.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde_json::Value;

pub(crate) const FIELD_TABLES: &str =
    "CREATE TABLE IF NOT EXISTS _sf_field (id TEXT PRIMARY KEY NOT NULL, \"table\" TEXT NOT NULL,
  label TEXT NOT NULL, description TEXT, type TEXT NOT NULL, options TEXT, \"to\" TEXT,
  fast INTEGER NOT NULL, position INTEGER NOT NULL, createdAt TEXT NOT NULL, createdBy TEXT,
  removedAt TEXT) WITHOUT ROWID";

/// Fields of one table that have an index.
const FAST: usize = 20;
const INDEX: &str = "_sf_field_";

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// An id goes into the text of an index: nothing else may.
fn is_id(id: &str) -> bool {
    id.strip_prefix("cf_").is_some_and(|rest| {
        rest.len() == 8
            && rest
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    })
}

/// Whether a batch may have changed the definitions.
pub(crate) fn touched_by(statements: &[Value]) -> bool {
    statements
        .iter()
        .filter_map(|s| s.get("sql").and_then(Value::as_str))
        .any(|sql| sql.to_ascii_lowercase().contains("_sf_field"))
}

/// Makes the indexes that the definitions ask for, and drops the others.
pub(crate) fn keep(conn: &Connection) -> rusqlite::Result<()> {
    let mut there: HashSet<String> = conn
        .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND substr(name, 1, 10) = ?1",
        )?
        .query_map([INDEX], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    let wanted: Vec<(String, String)> = conn
        .prepare(
            "SELECT f.id, f.\"table\" FROM _sf_field AS f
             WHERE f.fast = 1 AND f.removedAt IS NULL
             AND (SELECT count(*) FROM pragma_table_info(f.\"table\") WHERE name IN ('custom', 'createdAt')) = 2
             ORDER BY f.\"table\", f.position, f.id",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let mut made: HashMap<String, usize> = HashMap::new();
    for (id, table) in wanted {
        let rank = made.entry(table.clone()).or_default();
        if !is_id(&id) || *rank == FAST {
            continue;
        }
        *rank += 1;
        let name = format!("{INDEX}{id}");
        if there.remove(&name) {
            continue;
        }
        conn.execute_batch(&format!(
            "CREATE INDEX {} ON {} (\"custom\" ->> '$.{id}', \"createdAt\")",
            quote(&name),
            quote(&table)
        ))?;
    }
    for name in there {
        conn.execute_batch(&format!("DROP INDEX {}", quote(&name)))?;
    }
    Ok(())
}
