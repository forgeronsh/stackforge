import type { TableDefinition } from "../data.ts";
import { decodeRow } from "./codec.ts";
import { quote, type Tables } from "./columns.ts";
import { select, type Writes } from "./database.ts";
import { eraseFamily, type Start } from "./erase.ts";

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

/** Erases the rows of a guest (see {@link eraseFamily}), those in the trash too. */
export async function eraseRows(
  tables: Tables,
  writes: Writes,
  guest: string,
  at: string,
): Promise<void> {
  const starts: Start[] = [];
  for (const { table, own } of owned(tables)) {
    const rows = await select(
      writes,
      `SELECT "id" FROM ${quote(table.name)} WHERE ${quote(own)} = ?`,
      [guest],
    );
    starts.push({ table: table.name, ids: rows.map((row) => String(row["id"])) });
  }
  await eraseFamily(tables, writes, starts, at);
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
