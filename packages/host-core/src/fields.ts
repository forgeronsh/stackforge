/**
 * The custom fields of the tables that take some (`customFields: true`): their definitions are the
 * rows of `_sf_field`, which the SDK writes, and their values a JSON column of the table, `custom`.
 * An app cannot change its schema, so the host keeps the indexes of the fields to filter fast.
 * `crates/sf-host/src/fields.rs` does the same.
 */
import type { SqlDriver } from "./driver.ts";

export const FIELD_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS _sf_field (id TEXT PRIMARY KEY NOT NULL, "table" TEXT NOT NULL,
  label TEXT NOT NULL, description TEXT, type TEXT NOT NULL, options TEXT, "to" TEXT,
  fast INTEGER NOT NULL, position INTEGER NOT NULL, createdAt TEXT NOT NULL, createdBy TEXT,
  removedAt TEXT) WITHOUT ROWID`,
];

/** Fields of one table that have an index. */
const FAST = 20;
/** An id goes into the text of an index: nothing else may. */
const ID = /^cf_[a-z0-9]{8}$/;
const INDEX = "_sf_field_";

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Whether a batch may have changed the definitions. */
export const touchesFields = (statements: readonly { sql: string }[]): boolean =>
  statements.some(({ sql }) => sql.toLowerCase().includes("_sf_field"));

/** Makes the indexes that the definitions ask for, and drops the others. */
export function keepFields(driver: SqlDriver): void {
  const there = new Set(
    driver
      .exec("SELECT name FROM sqlite_master WHERE type = 'index' AND substr(name, 1, 10) = ?", [
        INDEX,
      ])
      .rows.map(([name]) => String(name)),
  );
  const wanted = driver.exec(
    `SELECT f.id, f."table" FROM _sf_field AS f
     WHERE f.fast = 1 AND f.removedAt IS NULL
     AND (SELECT count(*) FROM pragma_table_info(f."table") WHERE name IN ('custom', 'createdAt')) = 2
     ORDER BY f."table", f.position, f.id`,
  );
  const made = new Map<string, number>();
  for (const [id, table] of wanted.rows.map((row) => row.map(String)) as [string, string][]) {
    const rank = made.get(table) ?? 0;
    if (!ID.test(id) || rank === FAST) continue;
    made.set(table, rank + 1);
    if (there.delete(INDEX + id)) continue;
    driver.exec(
      `CREATE INDEX ${quote(INDEX + id)} ON ${quote(table)} ("custom" ->> '$.${id}', "createdAt")`,
    );
  }
  for (const name of there) driver.exec(`DROP INDEX ${quote(name)}`);
}
