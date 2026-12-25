import type { TableDefinition } from "../data.ts";
import { decodeRow } from "./codec.ts";
import { quote, type Tables } from "./columns.ts";
import { select, type Writes } from "./database.ts";
import { deletion, pointing } from "./trash.ts";

/*
 * What an app keeps of one guest: the rows that carry their id where `outside` of a table says
 * so, given back when they ask for a copy, and deleted with them.
 */

/** The tables whose rows belong to a guest, each with the column that says whose. */
const owned = (tables: Tables): { table: TableDefinition; own: string }[] =>
  [...tables.values()].flatMap((table) => {
    const own = table.outside?.guests?.own;
    return own === undefined ? [] : [{ table, own }];
  });

/** The rows of a guest by table, those in the trash too. */
export async function rowsOf(
  tables: Tables,
  writes: Writes,
  guest: string,
): Promise<Record<string, Record<string, unknown>[]>> {
  const found: Record<string, Record<string, unknown>[]> = {};
  for (const { table, own } of owned(tables)) {
    const rows = await select(
      writes,
      `SELECT * FROM ${quote(table.name)} WHERE ${quote(own)} = ? ORDER BY "id"`,
      [guest],
    );
    found[table.name] = rows.map((row) => decodeRow(row, table.row));
  }
  return found;
}

/**
 * Deletes for good the rows of a guest, those that go with them (`onDelete: "cascade"`), and what
 * the history kept of all of these.
 */
export async function eraseRows(tables: Tables, writes: Writes, guest: string): Promise<void> {
  const family = new Map<string, Set<string>>();
  const queue: { name: string; ids: string[] }[] = [];
  const reach = (name: string, rows: Record<string, unknown>[]) => {
    const known = family.get(name) ?? new Set<string>();
    const ids = rows.map((r) => String(r["id"])).filter((id) => !known.has(id));
    if (ids.length === 0) return;
    for (const id of ids) known.add(id);
    family.set(name, known);
    queue.push({ name, ids });
  };
  for (const { table, own } of owned(tables))
    reach(
      table.name,
      await select(writes, `SELECT "id" FROM ${quote(table.name)} WHERE ${quote(own)} = ?`, [
        guest,
      ]),
    );
  for (let next = queue.shift(); next !== undefined; next = queue.shift())
    for (const { from, by } of pointing(tables, next.name, "cascade"))
      reach(
        from.name,
        await select(
          writes,
          `SELECT "id" FROM ${quote(from.name)} WHERE ${quote(by)} IN (SELECT value FROM json_each(?))`,
          [JSON.stringify(next.ids)],
        ),
      );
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
  // Then what the history says of them, the deletion itself included.
  for (const [name, ids] of family)
    if (tables.get(name)?.history !== undefined)
      writes.add({
        sql: `DELETE FROM _sf_history WHERE "table" = ? AND row IN (SELECT value FROM json_each(?))`,
        params: [name, JSON.stringify([...ids])],
      });
}

/** When a guest who is kept that long (`12 months`, `90 days`) was last seen at the earliest. */
export function keptSince(keep: string, at: Date): Date {
  const [count = "", unit] = keep.split(" ");
  if (unit === "days") return new Date(at.getTime() - Number(count) * 86_400_000);
  const since = new Date(at);
  since.setUTCMonth(since.getUTCMonth() - Number(count));
  // The month may have no such day: its last one.
  if (since.getUTCDate() !== at.getUTCDate()) since.setUTCDate(0);
  return since;
}
