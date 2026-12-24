/**
 * The history of the tables that ask for one: SQLite writes down itself what each write changed,
 * whoever makes it (an action, raw SQL, a cascade). The host makes the triggers from the columns
 * the table has once its migrations ran. `crates/sf-host/src/history.rs` makes the same ones:
 * `fixtures/history/triggers.json` holds what both give.
 */
import type { SqlDriver } from "./driver.ts";

/** The tables with a history, by name; `except`: the fields whose changes are not kept. */
export type HistoryRules = Record<string, { except?: string[] | undefined }>;

/**
 * `_sf_history`: one row per write that changed something, `changes` as
 * `{ field: [before, after] }`. `_sf_history_now`: who writes and in which action, which the SDK
 * says before the writes of each batch.
 */
export const HISTORY_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS _sf_history (id INTEGER PRIMARY KEY AUTOINCREMENT,
  "table" TEXT NOT NULL, row TEXT NOT NULL, at TEXT NOT NULL, by TEXT, action TEXT,
  kind TEXT NOT NULL, changes TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS _sf_history_row ON _sf_history ("table", row, id)`,
  `CREATE INDEX IF NOT EXISTS _sf_history_at ON _sf_history ("table", at)`,
  `CREATE TABLE IF NOT EXISTS _sf_history_now (one INTEGER PRIMARY KEY CHECK (one = 1), at TEXT NOT NULL,
  by TEXT, action TEXT)`,
  `INSERT OR IGNORE INTO _sf_history_now (one, at) VALUES (1, '')`,
];

/** Kept by the framework: a change of these says nothing more. */
const KEPT = ["id", "createdAt", "updatedAt", "createdBy", "deletedAt", "deletedBy", "deletedWith"];
/** Cloudflare allows 32 arguments to a function. */
const GROUP = 30;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const text = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** The three triggers of a table, by name. */
export function historyTriggers(
  table: string,
  columns: readonly string[],
  except: readonly string[] = [],
): Record<string, string> {
  const fields = columns.filter((c) => !KEPT.includes(c) && !except.includes(c));
  const trash = ["deletedAt", "deletedWith"].every((c) => columns.includes(c));
  const moved =
    'CASE WHEN OLD."deletedAt" IS NULL AND NEW."deletedAt" IS NOT NULL THEN \'trash\'' +
    " WHEN OLD.\"deletedAt\" IS NOT NULL AND NEW.\"deletedAt\" IS NULL THEN 'restore' ELSE 'update' END";
  const changes = (after: (field: string) => string) => {
    const groups: string[] = [];
    for (let i = 0; i < fields.length; i += GROUP) {
      const cells = fields
        .slice(i, i + GROUP)
        .map((f) => `json_array(${text(f)}, OLD.${quote(f)}, ${after(f)})`);
      groups.push(`json_array(${cells.join(", ")})`);
    }
    if (groups.length === 0) return "'{}'";
    return (
      "(SELECT json_group_object(v.value ->> 0, json_array(v.value -> 1, v.value -> 2))" +
      ` FROM json_each(json_array(${groups.join(", ")})) AS g, json_each(g.value) AS v` +
      " WHERE v.value -> 1 IS NOT v.value -> 2)"
    );
  };
  const trigger = (event: string, row: string, kind: string, changed: string) => {
    const name = `_sf_history_${event.toLowerCase()}_${table}`;
    return [
      name,
      `CREATE TRIGGER ${quote(name)} AFTER ${event} ON ${quote(table)} BEGIN` +
        ' INSERT INTO _sf_history ("table", row, at, by, action, kind, changes)' +
        ` SELECT ${text(table)}, ${row}."id", n.at, n.by, n.action, c.kind, c.changes` +
        ` FROM (SELECT ${kind} AS kind, ${changed} AS changes) AS c, _sf_history_now AS n` +
        " WHERE c.kind <> 'update' OR c.changes <> '{}'; END",
    ];
  };
  return Object.fromEntries([
    trigger("INSERT", "NEW", "'insert'", "'{}'"),
    trigger(
      "UPDATE",
      "NEW",
      trash ? moved : "'update'",
      changes((f) => `NEW.${quote(f)}`),
    ),
    trigger(
      "DELETE",
      "OLD",
      "'delete'",
      changes(() => "NULL"),
    ),
  ]);
}

/** Takes the triggers away: a migration may change the columns they name. */
export function dropHistory(driver: SqlDriver): void {
  const found = driver.exec(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND substr(name, 1, 12) = '_sf_history_'",
  );
  for (const [name] of found.rows) driver.exec(`DROP TRIGGER ${quote(String(name))}`);
}

/** Makes the triggers of the tables that have a history, once the migrations ran. */
export function keepHistory(driver: SqlDriver, rules: HistoryRules): void {
  for (const [table, { except }] of Object.entries(rules)) {
    // JSON cannot hold bytes: a column of BLOB is left out.
    const columns = driver
      .exec("SELECT name FROM pragma_table_info(?) WHERE upper(type) <> 'BLOB' ORDER BY cid", [
        table,
      ])
      .rows.map(([name]) => String(name));
    if (columns.length === 0) continue;
    for (const sql of Object.values(historyTriggers(table, columns, except))) driver.exec(sql);
  }
}
