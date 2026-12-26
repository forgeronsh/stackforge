/**
 * The texts that several people edit at once, as the SDK writes them: `_sf_text` has one row per
 * text (`table` has the row its key names, `epoch` goes up when who may open it changes, `people` edited since `saved` last
 * ran), `_sf_text_update` its changes in the format of Yjs. `part` is null for an edit; the whole
 * text, written now and then in place of its edits, is cut in chunks: 1 when another follows,
 * 0 for the last. `crates/sf-host/src/database.rs` makes the same tables.
 */
export const SHARED_TEXT_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS _sf_text (name TEXT NOT NULL, key TEXT NOT NULL,
  "table" TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, edited_at TEXT, people TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (name, key)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS _sf_text_update (id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, key TEXT NOT NULL, part INTEGER, data BLOB NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS _sf_text_update_of ON _sf_text_update (name, key, id)`,
];
