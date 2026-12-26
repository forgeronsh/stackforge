/**
 * How long the tables that ask for it keep their rows (`retain` of a table). The app declares a
 * time, an admin may choose another, and the SDK erases each night what is over. This table of the
 * database says what applies. `crates/sf-host/src/retention.rs` does the same:
 * `fixtures/retention/rules.json` holds what both give.
 */
import { type SqlDriver, scalar } from "./driver.ts";

/** What each table declares: `days` after the date of the field `after`, or after its creation. */
export type RetainRules = Record<string, { days: number; after?: string | undefined }>;

/**
 * `declared`: the days the app asks for. `days`: those that apply, null for none. `chosen`: 1 when
 * an admin set them. A declared time that would erase rows at once does not apply by itself, for a
 * new version must not empty a table: it waits for an admin to say so.
 */
export const RETAIN_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS _sf_retain ("table" TEXT PRIMARY KEY NOT NULL, field TEXT NOT NULL,
  declared INTEGER NOT NULL, days INTEGER, chosen INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID`,
];

/** How long a table keeps its rows. */
export interface Retention {
  table: string;
  /** The field whose date counts. */
  after: string;
  declared: number;
  /** The days that apply; null: its rows are kept. */
  days: number | null;
  /** An admin set them. */
  chosen: boolean;
  /** The rows the declared time would erase at once: it waits for an admin. 0: it does not wait. */
  waiting: number;
}

const DAY_MS = 86_400_000;
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Writes down what the live version declares, once its migrations ran. */
export function keepRetention(driver: SqlDriver, rules: RetainRules): void {
  const known = Object.entries(rules).filter(([table, { after = "createdAt" }]) =>
    scalar(driver.exec("SELECT 1 FROM pragma_table_info(?) WHERE name = ?", [table, after])),
  );
  driver.exec(`DELETE FROM _sf_retain WHERE "table" NOT IN (SELECT value FROM json_each(?))`, [
    JSON.stringify(known.map(([table]) => table)),
  ]);
  // Days counted from another date are another rule: what applied before says nothing of it.
  for (const [table, { days, after = "createdAt" }] of known)
    driver.exec(
      `INSERT INTO _sf_retain ("table", field, declared) VALUES (?, ?, ?)
         ON CONFLICT ("table") DO UPDATE SET declared = excluded.declared, field = excluded.field,
           days = CASE WHEN field = excluded.field THEN days END,
           chosen = CASE WHEN field = excluded.field THEN chosen ELSE 0 END`,
      [table, after, days],
    );
}

/** The rows of a table that are over after so many days. */
function over(driver: SqlDriver, table: string, field: string, days: number, now: number): number {
  const before = new Date(now - days * DAY_MS).toISOString();
  const f = quote(field);
  return Number(
    scalar(
      driver.exec(`SELECT count(*) FROM ${quote(table)} WHERE ${f} > '' AND ${f} <= ?`, [before]),
    ),
  );
}

/** How long each table that says so keeps its rows. */
export function retentionOf(driver: SqlDriver, now: number): Retention[] {
  const { rows } = driver.exec(
    `SELECT "table", field, declared, days, chosen FROM _sf_retain ORDER BY "table"`,
  );
  return rows.map(([name, field, asked, applied, by]) => {
    const [table, after, declared] = [String(name), String(field), Number(asked)];
    const days = applied === null || applied === undefined ? null : Number(applied);
    const chosen = Number(by) === 1;
    const shorter = !chosen && (days === null || declared < days);
    const waiting = shorter ? over(driver, table, after, declared, now) : 0;
    return {
      table,
      after,
      declared,
      days: chosen || waiting > 0 ? days : declared,
      chosen,
      waiting,
    };
  });
}

/**
 * Sets how long a table keeps its rows: some days, null for no end, or `declared` for what the app
 * asks. Gives how many rows are over, so go the next night; null when the table declares nothing.
 * Unless `sure`, nothing is set when some are.
 */
export function setRetention(
  driver: SqlDriver,
  table: string,
  asked: number | null | "declared",
  { now, sure }: { now: number; sure: boolean },
): number | null {
  const row = driver.exec(`SELECT field, declared FROM _sf_retain WHERE "table" = ?`, [table])
    .rows[0];
  if (row === undefined) return null;
  const days = asked === "declared" ? Number(row[1]) : asked;
  const gone = days === null ? 0 : over(driver, table, String(row[0]), days, now);
  if (gone === 0 || sure)
    driver.exec(`UPDATE _sf_retain SET days = ?, chosen = ? WHERE "table" = ?`, [
      days,
      asked === "declared" ? 0 : 1,
      table,
    ]);
  return gone;
}

/** What applies now, for {@link putRetention}: an older copy put back must not bring its own. */
export function savedRetention(driver: SqlDriver): SavedRetention {
  const there = driver.exec("SELECT 1 FROM sqlite_master WHERE name = '_sf_retain'");
  if (there.rows.length === 0) return [];
  return driver
    .exec(`SELECT "table", field, declared, days, chosen FROM _sf_retain`)
    .rows.map((row) => row.map((cell) => (typeof cell === "string" ? cell : numberOf(cell))));
}

/** The rows of `_sf_retain`. */
export type SavedRetention = (string | number | null)[][];

const numberOf = (cell: unknown) => (cell === null ? null : Number(cell));

/** Puts back, in an older copy, how long its tables were kept just before. */
export function putRetention(driver: SqlDriver, saved: SavedRetention): void {
  for (const sql of RETAIN_TABLES) driver.exec(sql);
  for (const row of saved)
    driver.exec(
      `INSERT OR REPLACE INTO _sf_retain ("table", field, declared, days, chosen) VALUES (?, ?, ?, ?, ?)`,
      row,
    );
}
