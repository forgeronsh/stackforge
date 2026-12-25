import type { SqlValue } from "@stackforge/contracts/host-api";

import type { One, OnDelete, TableDefinition } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { quote, type Sql, type Tables } from "./columns.ts";
import { select, type Writes } from "./database.ts";

/*
 * The trash of the tables that ask for one. A row in it keeps its place in the database, with the
 * date, who deleted it, and `deletedWith`: the row that was deleted, which brings back with it all
 * that left along with it (`deals/d1`).
 */

/** The cron the host fires each night for an app that has something to delete by date: a trash. */
export const NIGHTLY_JOB = "_sf.nightly";

const DAY_MS = 86_400_000;
/** Rows deleted for good by one statement. */
const CHUNK = 500;

interface Link {
  /** The table whose rows point here. */
  from: TableDefinition;
  by: string;
}

/** What points at a table with this `onDelete`. */
export function pointing(tables: Tables, to: string, onDelete: OnDelete): Link[] {
  return [...tables.values()].flatMap((from) =>
    Object.values(from.relations)
      .filter((r): r is One => r.kind === "one" && r.to === to && r.onDelete === onDelete)
      .map(({ by }) => ({ from, by })),
  );
}

const cascades = (tables: Tables, to: string) =>
  pointing(tables, to, "cascade").filter(({ from }) => from.trash !== undefined);

/** Puts the rows that match in the trash, and what follows them there. */
export async function bury(
  table: TableDefinition,
  tables: Tables,
  writes: Writes,
  stamp: { now: string; by: string },
  where: Sql,
): Promise<void> {
  const mark = writes.pending.length;
  const { now, by } = stamp;
  writes.add({
    sql: `UPDATE ${quote(table.name)} SET "deletedAt" = ?, "deletedBy" = ?, "deletedWith" = ? || "id"${where.sql}`,
    params: [now, by, `${table.name}/`, ...where.params],
  });
  const buried = (name: string) => `SELECT "id" FROM ${quote(name)} WHERE "deletedAt" = ?`;
  const many = async (name: string) =>
    Number(
      (await select(writes, `SELECT COUNT(*) AS "n" FROM (${buried(name)})`, [now]))[0]?.["n"],
    );
  /** The tables reached, and how many of their rows are in: a table that gains some is read again. */
  const reached = new Map<string, number>([[table.name, 0]]);
  const queue = [table.name];
  for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
    for (const { from, by: field } of cascades(tables, parent)) {
      const child = quote(from.name);
      if (from.name === table.name && reached.get(table.name) === 0)
        reached.set(table.name, await many(table.name));
      writes.add({
        sql:
          `UPDATE ${child} SET "deletedAt" = ?, "deletedBy" = ?, "deletedWith" = ` +
          `(SELECT _p."deletedWith" FROM ${quote(parent)} AS _p WHERE _p."id" = ${child}.${quote(field)})` +
          ` WHERE "deletedAt" IS NULL AND ${quote(field)} IN (${buried(parent)})`,
        params: [now, by, now],
      });
      const rows = await many(from.name);
      if (rows > (reached.get(from.name) ?? 0)) {
        reached.set(from.name, rows);
        queue.push(from.name);
      }
    }
  }
  for (const name of reached.keys()) {
    for (const { from, by: field } of pointing(tables, name, "restrict")) {
      const live = from.trash === undefined ? "" : ` AND "deletedAt" IS NULL`;
      const held = await select(
        writes,
        `SELECT 1 FROM ${quote(from.name)} WHERE ${quote(field)} IN (${buried(name)})${live} LIMIT 1`,
        [now],
      );
      if (held.length === 0) continue;
      writes.undoTo(mark);
      throw new StackforgeError(
        "CONFLICT",
        `Rows of \`${from.name}\` still point at this row of \`${name}\`: delete them first, or give their relation an \`onDelete\`.`,
        { data: { table: name, from: from.name } },
      );
    }
  }
}

/** Takes a row out of the trash, with what left along with it. */
export async function unbury(
  table: TableDefinition,
  tables: Tables,
  writes: Writes,
  id: string,
): Promise<void> {
  const found = await select(
    writes,
    `SELECT "deletedWith" FROM ${quote(table.name)} WHERE "id" = ? AND "deletedAt" IS NOT NULL`,
    [id],
  );
  if (found[0] === undefined) {
    throw new StackforgeError("NOT_FOUND", `No row \`${id}\` in the trash of \`${table.name}\`.`);
  }
  const block = String(found[0]["deletedWith"]);
  if (block !== `${table.name}/${id}`) {
    throw new StackforgeError(
      "CONFLICT",
      `This row of \`${table.name}\` was deleted along with \`${block}\`: restore that one.`,
      { data: { table: table.name, deletedWith: block } },
    );
  }
  const names = new Set([table.name]);
  for (const name of names) for (const { from } of cascades(tables, name)) names.add(from.name);
  for (const name of names) {
    for (const relation of Object.values(tables.get(name)!.relations)) {
      if (relation.kind !== "one" || relation.onDelete === "setNull") continue;
      if (tables.get(relation.to)!.trash === undefined) continue;
      const held = await select(
        writes,
        `SELECT _p."id" FROM ${quote(name)} AS _c JOIN ${quote(relation.to)} AS _p ON _p."id" = _c.${quote(relation.by)}` +
          ` WHERE _c."deletedWith" = ? AND _p."deletedAt" IS NOT NULL AND _p."deletedWith" IS NOT ? LIMIT 1`,
        [block, block],
      );
      if (held[0] === undefined) continue;
      throw new StackforgeError(
        "CONFLICT",
        `This row points at \`${String(held[0]["id"])}\` of \`${relation.to}\`, which is in the trash: restore that one first.`,
        { data: { table: relation.to, id: held[0]["id"] } },
      );
    }
  }
  for (const name of names)
    writes.add({
      sql: `UPDATE ${quote(name)} SET "deletedAt" = NULL, "deletedBy" = NULL, "deletedWith" = NULL WHERE "deletedWith" = ?`,
      params: [block],
    });
}

/**
 * Deletes for good the rows of the trash that match; how many. One that another row still points
 * at stays: it goes once that one is gone.
 */
export async function empty(
  table: TableDefinition,
  tables: Tables,
  writes: Writes,
  matching: Sql,
  remove: (ids: string[]) => Promise<number>,
): Promise<number> {
  const t = quote(table.name);
  const held = pointing(tables, table.name, "restrict")
    .map(
      ({ from, by }) =>
        ` AND NOT EXISTS (SELECT 1 FROM ${quote(from.name)} AS _c WHERE _c.${quote(by)} = ${t}."id")`,
    )
    .join("");
  let total = 0;
  let after = "";
  for (;;) {
    const rows = await select(
      writes,
      `SELECT ${t}."id" AS "id" FROM ${t} WHERE ${t}."deletedAt" IS NOT NULL AND ${t}."id" > ? AND ${matching.sql}${held} ORDER BY ${t}."id" LIMIT ${CHUNK}`,
      [after, ...matching.params],
    );
    if (rows.length === 0) return total;
    const ids = rows.map((r) => String(r["id"]));
    after = ids.at(-1)!;
    total += await remove(ids);
  }
}

export const deletion = (table: string, ids: string[]): Sql => ({
  sql: `DELETE FROM ${quote(table)} WHERE "id" IN (SELECT value FROM json_each(?))`,
  params: [JSON.stringify(ids)] as SqlValue[],
});

/**
 * Deletes for good what has been in the trash longer than its table keeps it. Each statement is
 * saved on its own: one refused does not hold the others.
 */
export async function purge(
  tables: Tables,
  writes: Writes,
  at: Date,
  tell: (table: string, rows: number) => void,
): Promise<void> {
  const save = async (table: string, ids: string[]): Promise<number> => {
    // Only what was read just before decides, and the next night comes again.
    writes.forgetReads();
    writes.add(deletion(table, ids));
    try {
      await writes.flush();
      return ids.length;
    } catch (error) {
      if (!(error instanceof StackforgeError) || error.code !== "CONFLICT") throw error;
      if (ids.length === 1) return 0;
    }
    let saved = 0;
    for (const id of ids) saved += await save(table, [id]);
    return saved;
  };
  // A row may be held by another that goes in the same night: again until nothing goes.
  for (let left = tables.size; left > 0; left -= 1) {
    let gone = 0;
    for (const table of tables.values()) {
      if (table.trash === undefined) continue;
      const before = new Date(at.getTime() - table.trash.days * DAY_MS).toISOString();
      const rows = await empty(
        table,
        tables,
        writes,
        { sql: `"deletedAt" <= ?`, params: [before] },
        (ids) => save(table.name, ids),
      );
      if (rows > 0) tell(table.name, rows);
      gone += rows;
    }
    if (gone === 0) return;
  }
}
