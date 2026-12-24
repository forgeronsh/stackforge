import type { SqlValue } from "@stackforge/contracts/host-api";

import type { HistoryEntry } from "../context.ts";
import { StackforgeError } from "../errors.ts";
import { decode, unwrap } from "./codec.ts";
import { invalid, quote, type Columns, type Tables } from "./columns.ts";
import { select, type Writes } from "./database.ts";

/*
 * The history of the tables that ask for one. The host's triggers write it, in `_sf_history`, as
 * the values are stored: `{ field: [before, after] }`. The SDK reads it, and says before the
 * writes of each batch who makes them and in which action.
 */

/** Entries deleted by one statement of the night. */
const CHUNK = 5000;

const kept = (columns: Columns) => {
  if (columns.table.history === undefined)
    throw invalid(`\`history\` on \`${columns.table.name}\` needs a \`history\` in its table.`);
};

/** Says who writes what follows; nothing for an app where no table has a history. */
export function opening(
  tables: Tables,
  stamp: () => { now: string; by: string; action: string },
): (() => { sql: string; params: SqlValue[] }) | undefined {
  if (![...tables.values()].some((t) => t.history !== undefined)) return undefined;
  return () => {
    const { now, by, action } = stamp();
    return {
      sql: "UPDATE _sf_history_now SET at = ?, by = ?, action = ? WHERE one = 1",
      params: [now, by, action],
    };
  };
}

type Changes = Record<string, [SqlValue, SqlValue]>;

export async function entries(
  columns: Columns,
  writes: Writes,
  id: string,
  { limit, before }: { limit: number; before: number | undefined },
): Promise<HistoryEntry[]> {
  kept(columns);
  const rows = await select(
    writes,
    `SELECT id, at, by, action, kind, changes FROM _sf_history WHERE "table" = ? AND row = ?${before === undefined ? "" : " AND id < ?"} ORDER BY id DESC LIMIT ${limit}`,
    [columns.table.name, id, ...(before === undefined ? [] : [before])],
  );
  return rows.map((row) => ({
    id: Number(row["id"]),
    at: new Date(String(row["at"])),
    by: row["by"] as string | null,
    action: row["action"] as string | null,
    kind: row["kind"] as HistoryEntry["kind"],
    // A field that the schema no longer has says nothing any more.
    changes: Object.fromEntries(
      Object.entries(JSON.parse(String(row["changes"])) as Changes)
        .filter(([field]) => field in columns.shape)
        .map(([field, pair]) => [
          field,
          pair.map((v) => decode(v, columns.shape[field]!) ?? null) as [unknown, unknown],
        ]),
    ),
  }));
}

/** Writes the fields of a row as they were right after the entry `to`. */
export async function revert(
  columns: Columns,
  writes: Writes,
  id: string,
  to: number,
  { now, by }: { now: string; by: string },
): Promise<void> {
  kept(columns);
  const { name, trash, history } = columns.table;
  const since = await select(
    writes,
    `SELECT id, kind, changes FROM _sf_history WHERE "table" = ? AND row = ? AND id >= ? ORDER BY id DESC`,
    [name, id, to],
  );
  const target = since.pop();
  if (target === undefined || Number(target["id"]) !== to)
    throw new StackforgeError("NOT_FOUND", `The history of \`${id}\` has no entry ${to}.`);
  if (target["kind"] === "delete")
    throw invalid("This entry is a deletion: `revert` goes to a moment when the row existed.");
  const was: Record<string, SqlValue> = {};
  for (const entry of since) {
    const changes = JSON.parse(String(entry["changes"])) as Changes;
    for (const [field, [before]] of Object.entries(changes))
      if (field in columns.shape) was[field] = before;
  }
  const there = await select(writes, `SELECT * FROM ${quote(name)} WHERE "id" = ?`, [id]);
  if (trash !== undefined && there[0] !== undefined && there[0]["deletedAt"] !== null)
    throw new StackforgeError("CONFLICT", `This row of \`${name}\` is in the trash: restore it.`);
  if (there[0] !== undefined) {
    const fields = Object.keys(was);
    if (fields.length === 0) return;
    writes.add({
      sql: `UPDATE ${quote(name)} SET ${[...fields, "updatedAt"].map((f) => `${quote(f)} = ?`).join(", ")} WHERE "id" = ?`,
      params: [...fields.map((f) => was[f]!), now, id],
    });
    return;
  }
  // A deletion keeps every field that had a value, but for those the history leaves out.
  const lost = history!.except.filter((f) => {
    const schema = columns.shape[f];
    return schema !== undefined && !unwrap(schema).nullable;
  });
  if (lost.length > 0)
    throw invalid(
      `This row of \`${name}\` cannot come back: its history leaves out \`${lost.join("`, `")}\`.`,
    );
  const row = { id, createdAt: now, updatedAt: now, createdBy: by, ...was };
  writes.add({
    sql: `INSERT INTO ${quote(name)} (${Object.keys(row).map(quote).join(", ")}) VALUES (${Object.keys(
      row,
    )
      .map(() => "?")
      .join(", ")})`,
    params: Object.values(row),
  });
}

/** Forgets the entries older than what each table keeps. */
export async function forget(tables: Tables, writes: Writes, at: Date): Promise<void> {
  for (const { name, history } of tables.values()) {
    if (history === undefined) continue;
    const before = new Date(at.getTime() - history.days * 86_400_000).toISOString();
    for (;;) {
      const old = await select(
        writes,
        `SELECT 1 FROM _sf_history WHERE "table" = ? AND at < ? LIMIT 1`,
        [name, before],
      );
      if (old.length === 0) break;
      writes.forgetReads();
      writes.add({
        sql: `DELETE FROM _sf_history WHERE id IN (SELECT id FROM _sf_history WHERE "table" = ? AND at < ? ORDER BY at, id LIMIT ${CHUNK})`,
        params: [name, before],
      });
      await writes.flush();
    }
  }
}
