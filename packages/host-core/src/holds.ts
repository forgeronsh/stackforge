/**
 * What an admin holds, for a dispute say: nothing erases a row, or the rows that name a person,
 * while the hold lasts. SQLite refuses their deletion itself, whoever asks (an action, raw SQL, the
 * nightly work), and keeps aside what the history says of them. The triggers exist only while there
 * is a hold. `crates/sf-host/src/holds.rs` makes the same ones: `fixtures/holds/triggers.json`
 * holds what both give.
 */
import type { SqlDriver } from "./driver.ts";

/**
 * `_sf_hold`: the rows held, and the people, whose "table" is empty. `_sf_hold_past`: the entries of
 * the history that were to go meanwhile, put back when the hold ends.
 */
export const HOLD_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS _sf_hold ("table" TEXT NOT NULL, row TEXT NOT NULL, why TEXT NOT NULL,
  at TEXT NOT NULL, by TEXT NOT NULL, PRIMARY KEY ("table", row)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS _sf_hold_past (id INTEGER PRIMARY KEY, "table" TEXT NOT NULL,
  row TEXT NOT NULL, at TEXT NOT NULL, by TEXT, action TEXT, kind TEXT NOT NULL,
  changes TEXT NOT NULL)`,
];

/** Why something is held, since when, and who said so. */
export interface HoldReason {
  why: string;
  at: string;
  by: string;
}

/** A person held. */
export type PersonHold = HoldReason & { person: string };

/** A row held. */
export type RowHold = HoldReason & { table: string; row: string };

/** What the deletion of a held row answers. */
const REFUSED = "This row is held by an admin: it cannot be erased.";
/** Who wrote a row does not make the row theirs. */
const WRITERS = ["createdBy", "deletedBy"];
/** Cloudflare allows 32 arguments to a function. */
const GROUP = 30;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const text = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** The two triggers of a table, by name: its rows stay, and what the history says of them. */
export function holdTriggers(table: string, columns: readonly string[]): Record<string, string> {
  const cells = columns.filter((c) => !WRITERS.includes(c));
  const named = (row: string) => {
    const groups: string[] = [];
    for (let i = 0; i < cells.length; i += GROUP)
      groups.push(
        `json_array(${cells
          .slice(i, i + GROUP)
          .map((c) => `${row}.${quote(c)}`)
          .join(", ")})`,
      );
    return (
      `json_each(json_array(${groups.join(", ")})) AS g, json_each(g.value) AS v` +
      " WHERE (v.value = h.row OR instr(v.value, json_quote(h.row)) > 0)"
    );
  };
  const held = (id: string, person: string) =>
    `EXISTS (SELECT 1 FROM _sf_hold AS h WHERE (h."table" = ${text(table)} AND h.row = ${id})` +
    ` OR (h."table" = '' AND ${person}))`;
  const past = '"table", row, at, by, action, kind, changes';
  const rows = `_sf_hold_rows_${table}`;
  const history = `_sf_hold_past_${table}`;
  return {
    [rows]:
      `CREATE TRIGGER ${quote(rows)} BEFORE DELETE ON ${quote(table)} WHEN ` +
      held('OLD."id"', `EXISTS (SELECT 1 FROM ${named("OLD")})`) +
      ` BEGIN SELECT RAISE(ABORT, ${text(REFUSED)}); END`,
    [history]:
      `CREATE TRIGGER ${quote(history)} BEFORE DELETE ON _sf_history WHEN OLD."table" = ${text(table)} AND ` +
      held(
        "OLD.row",
        "(instr(OLD.changes, h.row) > 0 OR EXISTS" +
          ` (SELECT 1 FROM ${quote(table)} AS r, ${named("r")} AND r."id" = OLD.row))`,
      ) +
      ` BEGIN INSERT OR REPLACE INTO _sf_hold_past (id, ${past})` +
      ` VALUES (OLD.id, ${past.replaceAll(/"?\w+"?/g, (c) => `OLD.${c}`)}); END`,
  };
}

const listOf = (driver: SqlDriver, sql: string, params: string[] = []) =>
  driver.exec(sql, params).rows.map(([name]) => String(name));

/** Takes the triggers away: a migration may change the columns they name. */
export function dropHolds(driver: SqlDriver): void {
  for (const name of listOf(
    driver,
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND substr(name, 1, 9) = '_sf_hold_'",
  ))
    driver.exec(`DROP TRIGGER ${quote(name)}`);
}

/** Makes the triggers again, for the tables and the holds there are now. */
export function keepHolds(driver: SqlDriver): void {
  dropHolds(driver);
  // What was kept aside goes back first: the history forgets it in time once nothing holds it.
  driver.exec("INSERT OR IGNORE INTO _sf_history SELECT * FROM _sf_hold_past");
  driver.exec("DELETE FROM _sf_hold_past");
  if (driver.exec("SELECT 1 FROM _sf_hold LIMIT 1").rows.length === 0) return;
  for (const table of listOf(driver, "SELECT name FROM sqlite_master WHERE type = 'table'")) {
    if (/^(_sf_|_cf_|sqlite_)/.test(table)) continue;
    // JSON cannot hold bytes: a column of BLOB is left out.
    const columns = listOf(
      driver,
      "SELECT name FROM pragma_table_info(?) WHERE upper(type) <> 'BLOB' ORDER BY cid",
      [table],
    );
    if (!columns.includes("id")) continue;
    for (const sql of Object.values(holdTriggers(table, columns))) driver.exec(sql);
  }
}

/** The rows held in this database. The people held are those of the Organization. */
export function heldRows(driver: SqlDriver): RowHold[] {
  return driver
    .exec(
      `SELECT "table", row, why, at, by FROM _sf_hold WHERE "table" <> '' ORDER BY at, "table", row`,
    )
    .rows.map(([table, row, why, at, by]) => ({
      table: String(table),
      row: String(row),
      why: String(why),
      at: String(at),
      by: String(by),
    }));
}

/** Holds a row; false when there is none such. Inside a transaction of the caller. */
export function holdRow(driver: SqlDriver, { table, row, why, at, by }: RowHold): boolean {
  if (/^(_sf_|_cf_|sqlite_)/.test(table)) return false;
  const known = driver.exec("SELECT 1 FROM pragma_table_info(?) WHERE name = 'id'", [table]);
  if (known.rows.length === 0) return false;
  const there = driver.exec(`SELECT 1 FROM ${quote(table)} WHERE "id" = ?`, [row]);
  if (there.rows.length === 0) return false;
  driver.exec(
    `INSERT OR REPLACE INTO _sf_hold ("table", row, why, at, by) VALUES (?, ?, ?, ?, ?)`,
    [table, row, why, at, by],
  );
  keepHolds(driver);
  return true;
}

/** Holds a row no more; false when it was not held. Inside a transaction of the caller. */
export function releaseRow(driver: SqlDriver, table: string, row: string): boolean {
  const held = driver.exec(`SELECT 1 FROM _sf_hold WHERE "table" = ? AND row = ?`, [table, row]);
  if (table === "" || held.rows.length === 0) return false;
  driver.exec(`DELETE FROM _sf_hold WHERE "table" = ? AND row = ?`, [table, row]);
  keepHolds(driver);
  return true;
}

/** Holds these people, and no other. Inside a transaction of the caller. */
export function holdPeople(driver: SqlDriver, people: readonly PersonHold[]): void {
  driver.exec(`DELETE FROM _sf_hold WHERE "table" = ''`);
  for (const { person, why, at, by } of people)
    driver.exec(`INSERT INTO _sf_hold ("table", row, why, at, by) VALUES ('', ?, ?, ?, ?)`, [
      person,
      why,
      at,
      by,
    ]);
  keepHolds(driver);
}

/** The rows of `_sf_hold`: an older copy put back must not bring its own. */
export type SavedHolds = string[][];

/** What is held now, for {@link putHolds}. */
export function savedHolds(driver: SqlDriver): SavedHolds {
  const there = driver.exec("SELECT 1 FROM sqlite_master WHERE name = '_sf_hold'");
  if (there.rows.length === 0) return [];
  return driver
    .exec(`SELECT "table", row, why, at, by FROM _sf_hold`)
    .rows.map((row) => row.map(String));
}

/** Holds, in an older copy put back, what was held just before. */
export function putHolds(driver: SqlDriver, saved: SavedHolds): void {
  for (const sql of HOLD_TABLES) driver.exec(sql);
  driver.exec("DELETE FROM _sf_hold");
  for (const row of saved)
    driver.exec(`INSERT INTO _sf_hold ("table", row, why, at, by) VALUES (?, ?, ?, ?, ?)`, row);
  keepHolds(driver);
}
