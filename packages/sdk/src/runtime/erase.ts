import type { SqlValue } from "@stackforge/contracts/host-api";

import { quote, type Tables } from "./columns.ts";
import { select, type Writes } from "./database.ts";
import { deletion, pointing } from "./trash.ts";

/*
 * Erasing rows for real. A deletion can be undone: from the trash, from the history, from a
 * backup. Here the rows leave their table and the history, and the register of the database says
 * which ones, so that the host erases them again in an older copy it puts back.
 */

/** Rows of one table, by id. */
export interface Start {
  table: string;
  ids: string[];
}

/** Erases rows with those that go with them (`onDelete: "cascade"`), in the trash or not; how many by table. */
export async function eraseFamily(
  tables: Tables,
  writes: Writes,
  starts: readonly Start[],
  at: string,
): Promise<Record<string, number>> {
  const family = new Map<string, Set<string>>();
  const queue: Start[] = [];
  const reach = (table: string, ids: string[]) => {
    const known = family.get(table) ?? new Set<string>();
    const fresh = ids.filter((id) => !known.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) known.add(id);
    family.set(table, known);
    queue.push({ table, ids: fresh });
  };
  for (const { table, ids } of starts) reach(table, ids);
  for (let next = queue.shift(); next !== undefined; next = queue.shift())
    for (const { from, by } of pointing(tables, next.table, "cascade")) {
      const rows = await select(
        writes,
        `SELECT "id" FROM ${quote(from.name)} WHERE ${quote(by)} IN (SELECT value FROM json_each(?))`,
        [JSON.stringify(next.ids)],
      );
      reach(
        from.name,
        rows.map((row) => String(row["id"])),
      );
    }
  const left = new Set(family.keys());
  while (left.size > 0) {
    // First the tables nothing of what is left points at.
    const free = [...left].find((name) =>
      pointing(tables, name, "restrict").every(
        ({ from }) => from.name === name || !left.has(from.name),
      ),
    );
    const name = free ?? [...left][0]!;
    left.delete(name);
    writes.add(deletion(name, [...family.get(name)!]));
  }
  for (const [name, ids] of family) {
    const params: SqlValue[] = [name, JSON.stringify([...ids])];
    // What the history says of them, their deletion included.
    if (tables.get(name)?.history !== undefined)
      writes.add({
        sql: `DELETE FROM _sf_history WHERE "table" = ? AND row IN (SELECT value FROM json_each(?))`,
        params,
      });
    writes.add({
      sql: `INSERT OR REPLACE INTO _sf_erased ("table", row, at) SELECT ?, value, ? FROM json_each(?)`,
      params: [name, at, params[1]!],
    });
  }
  return Object.fromEntries([...family].map(([name, ids]) => [name, ids.size]));
}
