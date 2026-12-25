/**
 * The tables of a Durable Object's SQLite, as data: what a nightly backup keeps and a restore
 * puts back. Schema and rows; a BLOB is `{ "$b": base64 }`. SQLite integers past 2^53 lose
 * precision on the way, as everywhere in a Durable Object's JavaScript (see sql.ts).
 */

import { isSearchTable } from "@stackforge/host-core";

export interface TableDump {
  /** `CREATE TABLE` and `CREATE INDEX` statements, tables first; `table` is the index's. */
  schema: { type: string; name: string; table: string; sql: string }[];
  rows: Record<string, { columns: string[]; values: unknown[][] }>;
}

type Storage = DurableObjectState["storage"];

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const encode = (value: unknown): unknown =>
  value instanceof ArrayBuffer ? { $b: toBase64(new Uint8Array(value)) } : value;

const decode = (value: unknown): unknown =>
  typeof value === "object" && value !== null && "$b" in value
    ? fromBase64(String(value.$b)).buffer
    : value;

/**
 * The tables and indexes of the object: never SQLite's, Cloudflare's, restore points, nor search
 * indexes, which the next search builds again.
 */
function objects(storage: Storage, only: (table: string) => boolean): TableDump["schema"] {
  return Array.from(
    storage.sql
      .exec(
        `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL
           AND type IN ('table', 'index') AND name NOT LIKE 'sqlite_%'
           AND name NOT LIKE '_cf_%' AND name NOT LIKE '_sf_rp%'
         ORDER BY type = 'table' DESC, name`,
      )
      .raw(),
    ([type, name, table, sql]) => ({
      type: String(type),
      name: String(name),
      table: String(table),
      sql: String(sql),
    }),
  ).filter((o) => only(o.table) && !isSearchTable(o.table));
}

const everything = () => true;

const references = (sql: string, name: string) =>
  new RegExp(`REFERENCES\\s+"?${name}"?\\s*\\(`, "i").test(sql);

/**
 * The tables, each before the tables it references: SQLite empties a table it drops, and
 * emptying a table whose parent is already gone fails.
 */
export function dropOrder(schema: TableDump["schema"]): string[] {
  let left = schema.filter((o) => o.type === "table");
  const order: string[] = [];
  while (left.length > 0) {
    const free = left.filter(
      (t) => !left.some((other) => other !== t && references(other.sql, t.name)),
    );
    // A cycle of references: what is left goes in any order.
    const next = free.length > 0 ? free : left;
    order.push(...next.map((t) => t.name));
    left = left.filter((t) => !next.includes(t));
  }
  return order;
}

/** The tables `only` keeps (every table by default), with their indexes and rows. */
export function dumpTables(
  storage: Storage,
  only: (table: string) => boolean = everything,
): TableDump {
  const schema = objects(storage, only);
  const rows: TableDump["rows"] = {};
  for (const o of schema) {
    if (o.type !== "table") continue;
    const cursor = storage.sql.exec(`SELECT * FROM "${o.name}"`);
    const values = Array.from(cursor.raw(), (row) => row.map(encode));
    rows[o.name] = { columns: cursor.columnNames, values };
  }
  return { schema, rows };
}

/** The rows of each of `tables` whose `column` is `value`, as {@link insertRows} puts them back. */
export function dumpRows(
  storage: Storage,
  tables: readonly string[],
  column: string,
  value: string,
): TableDump["rows"] {
  return Object.fromEntries(
    tables.map((table) => {
      const cursor = storage.sql.exec(`SELECT * FROM "${table}" WHERE "${column}" = ?`, value);
      const values = Array.from(cursor.raw(), (row) => row.map(encode));
      return [table, { columns: cursor.columnNames, values }];
    }),
  );
}

/** Where a reading of tables in slices stopped: in which table, and after which row. */
export interface SliceMark {
  table: number;
  after: string | null;
}

/**
 * About how many characters of values a slice holds. A slice crosses from one Durable Object to
 * another in one call (32 MiB at most) and is sealed in memory: it stays far below both.
 */
const SLICE_CHARS = 4_000_000;

const weight = (value: unknown): number =>
  typeof value === "string"
    ? value.length + 8
    : value instanceof ArrayBuffer
      ? (value.byteLength * 4) / 3 + 16
      : 8;

/**
 * The rows of `tables` from `from`, up to about `max` characters; `next` is where the rest
 * starts, `null` at the end. The tables must not change between two slices of one dump.
 */
export function sliceTables(
  storage: Storage,
  tables: TableDump["schema"],
  from: SliceMark = { table: 0, after: null },
  max: number = SLICE_CHARS,
): { rows: TableDump["rows"]; next: SliceMark | null } {
  const rows: TableDump["rows"] = {};
  let size = 0;
  for (let i = from.table; i < tables.length; i += 1) {
    const { name, sql } = tables[i] as TableDump["schema"][number];
    let after = i === from.table ? from.after : null;
    // Rows are walked by rowid; a table without one, or that hides it, is walked by position.
    const byRowid = !/WITHOUT\s+ROWID/i.test(sql) && !/\b_rowid_\b/i.test(sql);
    const cursor = byRowid
      ? after === null
        ? storage.sql.exec(`SELECT CAST(_rowid_ AS TEXT), * FROM "${name}" ORDER BY _rowid_`)
        : storage.sql.exec(
            `SELECT CAST(_rowid_ AS TEXT), * FROM "${name}" WHERE _rowid_ > CAST(? AS INTEGER)
               ORDER BY _rowid_`,
            after,
          )
      : storage.sql.exec(`SELECT NULL, * FROM "${name}" LIMIT -1 OFFSET ?`, Number(after ?? 0));
    const values: unknown[][] = [];
    rows[name] = { columns: cursor.columnNames.slice(1), values };
    for (const [rowid, ...row] of cursor.raw()) {
      values.push(row.map(encode));
      after = byRowid ? String(rowid) : String(Number(after ?? 0) + 1);
      size += row.reduce<number>((total, value) => total + weight(value), 0);
      if (size >= max) return { rows, next: { table: i, after } };
    }
  }
  return { rows, next: null };
}

/** The tables `only` keeps, their schema apart and their rows in slices, read in one go. */
export function dumpSlices(
  storage: Storage,
  only: (table: string) => boolean,
): { schema: TableDump["schema"]; slices: TableDump["rows"][] } {
  const schema = objects(storage, only);
  const tables = schema.filter((o) => o.type === "table");
  const slices: TableDump["rows"][] = [];
  let mark: SliceMark | null = { table: 0, after: null };
  while (mark !== null) {
    const slice: ReturnType<typeof sliceTables> = sliceTables(storage, tables, mark);
    slices.push(slice.rows);
    mark = slice.next;
  }
  return { schema, slices };
}

/** Puts rows into the tables they name, `into` telling a table's name here. */
export function insertRows(
  storage: Storage,
  rows: TableDump["rows"],
  into: (table: string) => string | null = (table) => table,
): void {
  for (const [table, { columns, values }] of Object.entries(rows)) {
    const target = into(table);
    if (target === null || columns.length === 0) continue;
    const names = columns.map((c) => `"${c}"`).join(", ");
    const marks = columns.map(() => "?").join(", ");
    for (const row of values)
      storage.sql.exec(`INSERT INTO "${target}" (${names}) VALUES (${marks})`, ...row.map(decode));
  }
}

/**
 * Replaces the tables `only` keeps by the dump's, in one transaction: all or nothing. A table
 * `only` keeps that the dump has not is dropped; one it does not keep is left as it is.
 */
export function loadTables(
  storage: Storage,
  dump: { schema: TableDump["schema"]; slices: TableDump["rows"][] },
  only: (table: string) => boolean = everything,
): void {
  const sql = storage.sql;
  storage.transactionSync(() => {
    // Rows go back in any order: references are checked when the transaction ends.
    sql.exec("PRAGMA defer_foreign_keys = ON");
    for (const name of dropOrder(objects(storage, only))) sql.exec(`DROP TABLE "${name}"`);
    for (const o of dump.schema) if (only(o.table)) sql.exec(o.sql);
    for (const rows of dump.slices)
      insertRows(storage, rows, (table) => (only(table) ? table : null));
  });
}
