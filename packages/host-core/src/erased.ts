/**
 * The register of the rows an app erased (`erase` of a table, a guest removed): which ones and
 * when, never what they held. It is written with the deletion itself, and what puts an older copy
 * of a database back reads it: the rows erased since do not come back. `crates/sf-install/src/erased.rs`
 * does the same: `fixtures/erased/replay.json` holds what both give.
 */
import type { SqlDriver } from "./driver.ts";

export const ERASED_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS _sf_erased ("table" TEXT NOT NULL, row TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY ("table", row)) WITHOUT ROWID`,
];

/**
 * One row erased: its table, its id, and when. Or a person erased, whom rows named: the table and
 * the field (`issues/assigneeId`), and the id of the person.
 */
export type Erased = [table: string, row: string, at: string];

/** Who the rows that named a person erased name now (`FORMER_MEMBER` of the SDK). */
const FORMER = "per_former";

/** Ids given to one statement. */
const CHUNK = 1000;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

const tablesOf = (driver: SqlDriver): Set<string> =>
  new Set(
    driver
      .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
      .rows.map(([name]) => String(name)),
  );

/** What was erased in this database so far. */
export function erasedRows(driver: SqlDriver): Erased[] {
  if (!tablesOf(driver).has("_sf_erased")) return [];
  return driver
    .exec('SELECT "table", row, at FROM _sf_erased')
    .rows.map(([table, row, at]) => [String(table), String(row), String(at)]);
}

/** A column that points at the rows of a table. */
interface Link {
  from: string;
  by: string;
  to: string;
  /** Those rows go with the one they point at, or cannot do without it. */
  follows: boolean;
}

function linksOf(driver: SqlDriver, tables: Iterable<string>): Link[] {
  const found: Link[] = [];
  for (const from of tables) {
    // Neither ours nor those of the storage point at anything.
    if (/^(_sf_|_cf_|sqlite_)/.test(from)) continue;
    const keys = driver.exec(
      `SELECT k."from", k."table", k.on_delete, c."notnull" FROM pragma_foreign_key_list(?) AS k
         JOIN pragma_table_info(?) AS c ON c.name = k."from"`,
      [from, from],
    );
    for (const [by, to, onDelete, needed] of keys.rows)
      found.push({
        from,
        by: String(by),
        to: String(to),
        follows: onDelete === "CASCADE" || (onDelete !== "SET NULL" && Number(needed) === 1),
      });
  }
  return found;
}

/**
 * Erases again, in an older copy just put back, the rows of `erased` it does not know as erased:
 * with what follows them, and what the history says of all these. A row of the copy that still
 * points at one lets go of it, or goes too when it cannot. How many of `erased` were to erase.
 * Inside a transaction of the caller.
 */
export function eraseAgain(driver: SqlDriver, erased: readonly Erased[]): number {
  const known = new Set(erasedRows(driver).map((e) => JSON.stringify(e)));
  const again = erased.filter((e) => !known.has(JSON.stringify(e)));
  if (again.length === 0) return 0;
  // References are checked when the transaction ends.
  driver.exec("PRAGMA defer_foreign_keys = ON");
  for (const sql of ERASED_TABLES) driver.exec(sql);
  const tables = tablesOf(driver);
  const links = linksOf(driver, tables);
  const family = new Map<string, Set<string>>();
  const queue: { table: string; ids: string[] }[] = [];
  const reach = (table: string, ids: string[]) => {
    const seen = family.get(table) ?? new Set<string>();
    family.set(table, seen);
    const fresh = ids.filter((id) => !seen.has(id));
    for (const id of fresh) seen.add(id);
    for (let i = 0; i < fresh.length; i += CHUNK)
      queue.push({ table, ids: fresh.slice(i, i + CHUNK) });
  };
  for (const [table, row, at] of again) {
    driver.exec('INSERT OR REPLACE INTO _sf_erased ("table", row, at) VALUES (?, ?, ?)', [
      table,
      row,
      at,
    ]);
  }
  for (const table of new Set(again.map(([name]) => name)))
    if (tables.has(table))
      reach(
        table,
        again.flatMap(([name, row]) => (name === table ? [row] : [])),
      );
  const deletions: { table: string; ids: string }[] = [];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { table } = next;
    const ids = JSON.stringify(next.ids);
    deletions.push({ table, ids });
    for (const { from, by, follows } of links.filter(({ to }) => to === table)) {
      const pointing = `WHERE ${quote(by)} IN (SELECT value FROM json_each(?))`;
      if (follows) {
        const rows = driver.exec(`SELECT "id" FROM ${quote(from)} ${pointing}`, [ids]).rows;
        reach(
          from,
          rows.map(([id]) => String(id)),
        );
      } else driver.exec(`UPDATE ${quote(from)} SET ${quote(by)} = NULL ${pointing}`, [ids]);
    }
  }
  for (const { table, ids } of deletions)
    driver.exec(`DELETE FROM ${quote(table)} WHERE "id" IN (SELECT value FROM json_each(?))`, [
      ids,
    ]);
  // Last, with what the deletion itself wrote there.
  if (tables.has("_sf_history"))
    for (const { table, ids } of deletions)
      driver.exec(
        `DELETE FROM _sf_history WHERE "table" = ? AND row IN (SELECT value FROM json_each(?))`,
        [table, ids],
      );
  // And the texts people wrote in these rows (`documents.ts`).
  if (tables.has("_sf_doc"))
    for (const { table, ids } of deletions) {
      const theirs = `"table" = ? AND key IN (SELECT value FROM json_each(?))`;
      driver.exec(
        `DELETE FROM _sf_doc_update WHERE (document, key) IN (SELECT document, key FROM _sf_doc WHERE ${theirs})`,
        [table, ids],
      );
      driver.exec(`DELETE FROM _sf_doc WHERE ${theirs}`, [table, ids]);
    }
  renameAgain(driver, again, tables);
  return again.length;
}

/** Puts a former member where the copy still names a person erased, alone or inside some JSON. */
function renameAgain(driver: SqlDriver, again: readonly Erased[], tables: Set<string>): void {
  const forget = (table: string, field: string, person: string) => {
    const f = quote(field);
    const [id, inside] = [person, JSON.stringify(person)];
    driver.exec(
      `UPDATE ${quote(table)} SET ${f} = CASE WHEN ${f} = ? THEN ? ELSE replace(${f}, ?, ?) END
         WHERE ${f} = ? OR instr(${f}, ?) > 0`,
      [id, FORMER, inside, JSON.stringify(FORMER), id, inside],
    );
  };
  const named = again.flatMap(([place, person]) => {
    const [table = "", field] = place.split("/");
    if (field === undefined || !tables.has(table)) return [];
    const known = driver.exec("SELECT 1 FROM pragma_table_info(?) WHERE name = ?", [table, field]);
    return known.rows.length === 0 ? [] : [{ table, field, person }];
  });
  if (named.length === 0) return;
  // Without the row of `_sf_history_now` the triggers write nothing: they would keep the name.
  const history = tables.has("_sf_history");
  if (history) driver.exec("DELETE FROM _sf_history_now");
  for (const { table, field, person } of named) forget(table, field, person);
  if (!history) return;
  driver.exec("INSERT INTO _sf_history_now (one, at) VALUES (1, '')");
  for (const person of new Set(named.map((n) => n.person)))
    for (const field of ["by", "changes"]) forget("_sf_history", field, person);
}
