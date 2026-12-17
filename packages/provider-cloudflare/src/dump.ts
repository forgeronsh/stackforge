/**
 * The tables of a Durable Object's SQLite, as data: what a nightly backup keeps and a restore
 * puts back. Schema and rows; a BLOB is `{ "$b": base64 }`. SQLite integers past 2^53 lose
 * precision on the way, as everywhere in a Durable Object's JavaScript (see sql.ts).
 */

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

/** The tables and indexes of the object: never SQLite's, Cloudflare's, nor restore points. */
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
  ).filter((o) => only(o.table));
}

const everything = () => true;

const references = (sql: string, name: string) =>
  new RegExp(`REFERENCES\\s+"?${name}"?\\s*\\(`, "i").test(sql);

/**
 * The tables, each before the tables it references: SQLite empties a table it drops, and
 * emptying a table whose parent is already gone fails.
 */
function dropOrder(schema: TableDump["schema"]): string[] {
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

/**
 * Replaces the tables `only` keeps by the dump's, in one transaction: all or nothing. A table
 * `only` keeps that the dump has not is dropped; one it does not keep is left as it is.
 */
export function loadTables(
  storage: Storage,
  dump: TableDump,
  only: (table: string) => boolean = everything,
): void {
  const sql = storage.sql;
  storage.transactionSync(() => {
    // Rows go back in any order: references are checked when the transaction ends.
    sql.exec("PRAGMA defer_foreign_keys = ON");
    for (const name of dropOrder(objects(storage, only))) sql.exec(`DROP TABLE "${name}"`);
    for (const o of dump.schema) if (only(o.table)) sql.exec(o.sql);
    for (const [table, { columns, values }] of Object.entries(dump.rows)) {
      if (!only(table) || columns.length === 0) continue;
      const names = columns.map((c) => `"${c}"`).join(", ");
      const marks = columns.map(() => "?").join(", ");
      for (const row of values)
        sql.exec(`INSERT INTO "${table}" (${names}) VALUES (${marks})`, ...row.map(decode));
    }
  });
}
