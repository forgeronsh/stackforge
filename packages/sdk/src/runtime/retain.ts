import { quote, type Sql, type Tables } from "./columns.ts";
import { select, type Writes } from "./database.ts";
import { eraseFamily } from "./erase.ts";
import { StackforgeError } from "../errors.ts";

/*
 * The rows kept long enough (`retain` of a table) are erased for good each night, with what
 * follows them and what the history says of them. The host keeps which time applies in
 * `_sf_retain`: the one an admin chose, or the one the app declares.
 */

const DAY_MS = 86_400_000;
/** Rows erased by one batch. */
const CHUNK = 500;

/** What the night did to a table: rows erased, or how many wait for an admin to agree. */
export type Told = (table: string, what: { erased: number } | { waiting: number }) => void;

export async function eraseOver(
  tables: Tables,
  writes: Writes,
  at: Date,
  tell: Told,
): Promise<void> {
  if (![...tables.values()].some((t) => t.retain !== undefined)) return;
  const over = (field: string, days: number): Sql => ({
    sql: `${quote(field)} > '' AND ${quote(field)} <= ?`,
    params: [new Date(at.getTime() - days * DAY_MS).toISOString()],
  });
  const erase = async (table: string, ids: string[]): Promise<number> => {
    writes.forgetReads();
    const undo = writes.mark();
    try {
      await eraseFamily(tables, writes, [{ table, ids }], at.toISOString());
      await writes.flush();
      return ids.length;
    } catch (error) {
      if (!(error instanceof StackforgeError) || error.code !== "CONFLICT") throw error;
      undo();
    }
    // Another row still points at one of them: that one stays, until the night it no longer does.
    let gone = 0;
    if (ids.length > 1) for (const id of ids) gone += await erase(table, [id]);
    return gone;
  };
  for (const rule of await select(
    writes,
    `SELECT "table", field, declared, days, chosen FROM _sf_retain ORDER BY "table"`,
    [],
  )) {
    const [table, field, declared] = [
      String(rule["table"]),
      String(rule["field"]),
      Number(rule["declared"]),
    ];
    if (!tables.has(table)) continue;
    let days = rule["days"] === null ? null : Number(rule["days"]);
    if (Number(rule["chosen"]) !== 1 && days !== declared) {
      const shorter = days === null || declared < days;
      const { sql, params } = over(field, declared);
      const rows = shorter
        ? await select(writes, `SELECT count(*) AS n FROM ${quote(table)} WHERE ${sql}`, params)
        : [];
      const waiting = Number(rows[0]?.["n"] ?? 0);
      if (waiting > 0) tell(table, { waiting });
      else {
        days = declared;
        writes.add({
          sql: `UPDATE _sf_retain SET days = declared WHERE "table" = ?`,
          params: [table],
        });
        await writes.flush();
      }
    }
    if (days === null) continue;
    const { sql, params } = over(field, days);
    let erased = 0;
    for (let after = ""; ;) {
      const rows = await select(
        writes,
        `SELECT "id" FROM ${quote(table)} WHERE "id" > ? AND ${sql} ORDER BY "id" LIMIT ${CHUNK}`,
        [after, ...params],
      );
      if (rows.length === 0) break;
      const ids = rows.map((row) => String(row["id"]));
      after = ids.at(-1)!;
      erased += await erase(table, ids);
    }
    if (erased > 0) tell(table, { erased });
  }
}
