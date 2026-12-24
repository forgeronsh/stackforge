import type { z } from "zod";

import { TRASH_COLUMNS, type One, type TableDefinition } from "../data.ts";
import { shapeOf, storageOf, unwrap } from "./codec.ts";

/*
 * The SQL of a table, from its row schema: what `stackforge db diff` writes into migrations/ and
 * what testApp applies to the in-memory host. Column names are the field names, as the code
 * queries them (`orderBy("updatedAt")`).
 */

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function tableSql(definition: TableDefinition): string[] {
  const shape = shapeOf(definition.row);
  if (!shape || !("id" in shape)) {
    throw new TypeError(
      `The row of table \`${definition.name}\` must be an object with an \`id\`.`,
    );
  }
  const links = Object.values(definition.relations).filter((r) => r.kind === "one");
  const columns = Object.entries(shape).map(
    ([field, schema]) =>
      column(field, schema) +
      // A table that has rows already takes the column.
      (definition.customFields && field === "custom" ? " DEFAULT '{}'" : "") +
      reference(links.find((l) => l.by === field)),
  );
  for (const extra of ["createdAt", "updatedAt", "createdBy"]) {
    if (!(extra in shape))
      columns.push(`${quote(extra)} TEXT${extra === "createdBy" ? "" : " NOT NULL"}`);
  }
  if (definition.trash !== undefined)
    for (const extra of TRASH_COLUMNS) if (!(extra in shape)) columns.push(`${quote(extra)} TEXT`);
  const statements = [`CREATE TABLE ${quote(definition.name)} (\n  ${columns.join(",\n  ")}\n)`];
  const index = (fields: readonly string[], unique: boolean) => {
    const name = `${definition.name}_${fields.join("_")}${unique ? "_unique" : ""}`;
    statements.push(
      `CREATE ${unique ? "UNIQUE " : ""}INDEX ${quote(name)} ON ${quote(definition.name)} (${fields.map(quote).join(", ")})${unique && definition.trash !== undefined ? ' WHERE "deletedAt" IS NULL' : ""}`,
    );
  };
  // Without an index on the link, each deletion on the other side reads this whole table.
  const led = new Set([...definition.indexes, ...definition.unique].map((fields) => fields[0]));
  for (const by of new Set(links.map((l) => l.by))) if (!led.has(by)) index([by], false);
  for (const fields of definition.indexes) index(fields, false);
  // A name in the trash is free again: only the live rows are unique.
  for (const fields of definition.unique) index(fields, true);
  if (definition.trash !== undefined)
    for (const column of ["deletedAt", "deletedWith"])
      statements.push(
        `CREATE INDEX ${quote(`${definition.name}_${column}`)} ON ${quote(definition.name)} (${quote(column)}) WHERE ${quote(column)} IS NOT NULL`,
      );
  return statements;
}

const ON_DELETE = { restrict: "", cascade: " ON DELETE CASCADE", setNull: " ON DELETE SET NULL" };

/**
 * The key of a `one`. It is checked at each statement: a key checked at the end of a transaction
 * (DEFERRABLE) restarts the whole database on Cloudflare instead of giving an error. `restrict`
 * is what SQLite does without a word; RESTRICT itself would refuse a parent and its children
 * deleted by one statement.
 */
const reference = (link?: One) =>
  link === undefined ? "" : ` REFERENCES ${quote(link.to)} ("id")${ON_DELETE[link.onDelete]}`;

function column(field: string, schema: z.ZodType): string {
  const storage = storageOf(schema);
  const type = storage === "JSON" ? "TEXT" : storage;
  if (field === "id") return `${quote(field)} ${type} PRIMARY KEY NOT NULL`;
  return `${quote(field)} ${type}${unwrap(schema).nullable ? "" : " NOT NULL"}`;
}

/** Every statement of the app's tables, in order, as one migration file. */
export function migrationSql(tables: readonly TableDefinition[]): string {
  return `${tables.flatMap((t) => tableSql(t)).join(";\n\n")};\n`;
}
