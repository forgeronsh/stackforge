import type { TableDefinition } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { decodeRow } from "./codec.ts";
import { quote, type Sql, type Tables } from "./columns.ts";
import { select, type Writes } from "./database.ts";
import { eraseFamily } from "./erase.ts";

/*
 * What an app holds of one person, by the marks of its tables (`people`): the rows about them,
 * and those that only name them. The host asks for the plan, the copy or the erasure; no code of
 * the app takes part.
 */

/** Who every person erased becomes where a row only named them: the same for all. */
export const FORMER_MEMBER = "per_former";

/** What erasing a person does, or would do, by table. */
export interface PersonReport {
  /** Rows erased: those about the person, and those that go with them. */
  deleted: Record<string, number>;
  /** Rows that named the person, and now name a former member. */
  replaced: Record<string, number>;
  /** Rows about the person that stay, by id: another row still points at them. */
  kept: Record<string, string[]>;
}

/** What an app holds of a person. */
export interface PersonCopy {
  /** The rows about them, by table. */
  about: Record<string, Record<string, unknown>[]>;
  /** The ids of the rows that name them, by table. */
  mentions: Record<string, string[]>;
}

/** Whether one of these columns holds the person, alone or somewhere in its JSON. */
const naming = (fields: readonly string[], person: string): Sql => ({
  sql:
    fields.map((f) => `coalesce(${quote(f)} = ? OR instr(${quote(f)}, ?) > 0, 0)`).join(" OR ") ||
    "0",
  params: fields.flatMap(() => [person, JSON.stringify(person)]),
});

const marked = (table: TableDefinition, mark: "about" | "mention"): string[] =>
  Object.entries(table.people).flatMap(([field, as]) => (as === mark ? [field] : []));

/** The columns that name people without the row being about them, those Stackforge keeps too. */
const mentions = (table: TableDefinition): string[] => [
  ...marked(table, "mention"),
  "createdBy",
  ...(table.trash === undefined ? [] : ["deletedBy"]),
];

const idsOf = async (writes: Writes, table: TableDefinition, where: Sql): Promise<string[]> =>
  (
    await select(
      writes,
      `SELECT "id" FROM ${quote(table.name)} WHERE ${where.sql} ORDER BY "id"`,
      where.params,
    )
  ).map((row) => String(row["id"]));

export async function copyOf(tables: Tables, writes: Writes, person: string): Promise<PersonCopy> {
  const copy: PersonCopy = { about: {}, mentions: {} };
  for (const table of tables.values()) {
    const about = naming(marked(table, "about"), person);
    const rows = await select(
      writes,
      `SELECT * FROM ${quote(table.name)} WHERE ${about.sql} ORDER BY "id"`,
      about.params,
    );
    if (rows.length > 0) copy.about[table.name] = rows.map((row) => decodeRow(row, table.row));
    const named = naming(mentions(table), person);
    const ids = await idsOf(writes, table, {
      sql: `(${named.sql}) AND NOT (${about.sql})`,
      params: [...named.params, ...about.params],
    });
    if (ids.length > 0) copy.mentions[table.name] = ids;
  }
  return copy;
}

/**
 * Erases a person: the rows about them, one table after the other, then their name in the others
 * and in the history. `settle` saves the writes kept so far, or for a plan only tries them. Done
 * again after a stop half-way, it ends the work.
 */
export async function erasePerson(
  tables: Tables,
  writes: Writes,
  person: string,
  at: string,
  settle: () => Promise<void>,
  /** Whether the app has a `document()`: the host keeps who wrote in one until `saved` ran. */
  documents = false,
): Promise<PersonReport> {
  const report: PersonReport = { deleted: {}, replaced: {}, kept: {} };
  const erase = async (starts: { table: string; ids: string[] }[]): Promise<boolean> => {
    const undo = writes.mark();
    try {
      const gone = await eraseFamily(tables, writes, starts, at);
      await settle();
      for (const [table, rows] of Object.entries(gone))
        report.deleted[table] = (report.deleted[table] ?? 0) + rows;
      return true;
    } catch (error) {
      if (!(error instanceof StackforgeError) || error.code !== "CONFLICT") throw error;
      undo();
      return false;
    }
  };
  const about = async () => {
    const starts: { table: string; ids: string[] }[] = [];
    for (const table of tables.values()) {
      const ids = await idsOf(writes, table, naming(marked(table, "about"), person));
      if (ids.length > 0) starts.push({ table: table.name, ids });
    }
    return starts;
  };
  let left = await about();
  if (left.length > 0 && !(await erase(left))) {
    // Something points at one of them: row by row, until none can go any more.
    for (let gone = true; gone;) {
      gone = false;
      for (const { table, ids } of left)
        for (const id of ids) gone = (await erase([{ table, ids: [id] }])) || gone;
      left = await about();
    }
    for (const { table, ids } of left) report.kept[table] = ids;
  }

  const fields: string[] = [];
  const updates: Sql[] = [];
  for (const table of tables.values()) {
    // A row that stays keeps whom it is about.
    const named = mentions(table);
    fields.push(...named.map((field) => `${table.name}/${field}`));
    const where = naming(named, person);
    const ids = await idsOf(writes, table, where);
    if (ids.length === 0) continue;
    report.replaced[table.name] = ids.length;
    updates.push(forget(table.name, named, person, where));
  }
  // Without this row the triggers of the history write nothing: they would keep the name.
  const history = [...tables.values()].some((table) => table.history !== undefined);
  if (updates.length > 0) {
    writes.add({ sql: "DELETE FROM _sf_history_now", params: [] });
    for (const update of updates) writes.add(update);
    writes.add({ sql: "INSERT INTO _sf_history_now (one, at) VALUES (1, '')", params: [] });
  }
  if (history) writes.add(forget("_sf_history", ["by", "changes"], person));
  if (documents) {
    fields.push("_sf_doc/people");
    writes.add(forget("_sf_doc", ["people"], person));
  }
  writes.add({
    sql: `INSERT OR REPLACE INTO _sf_erased ("table", row, at) SELECT value, ?, ? FROM json_each(?)`,
    params: [person, at, JSON.stringify(fields)],
  });
  await settle();
  return report;
}

/** Puts a former member where these columns name the person. */
function forget(
  table: string,
  fields: readonly string[],
  person: string,
  where: Sql = naming(fields, person),
): Sql {
  const set = fields.map(
    (f) => `${quote(f)} = CASE WHEN ${quote(f)} = ? THEN ? ELSE replace(${quote(f)}, ?, ?) END`,
  );
  return {
    sql: `UPDATE ${quote(table)} SET ${set.join(", ")} WHERE ${where.sql}`,
    params: [
      ...fields.flatMap(() => [
        person,
        FORMER_MEMBER,
        JSON.stringify(person),
        JSON.stringify(FORMER_MEMBER),
      ]),
      ...where.params,
    ],
  };
}
