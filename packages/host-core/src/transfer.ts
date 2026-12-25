/**
 * The imports and exports of an app, one row each: the SDK writes how far each one is with the rows
 * it saves. `crates/sf-host/src/database.rs` makes the same table.
 */
export const TRANSFER_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS _sf_transfer (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
  by TEXT, at TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL)`,
];
