/**
 * The sites that may show the `embed` pages of an app in a frame, as an admin listed them. In
 * the host's own SQLite: each instance has its own list. sf-host's `embeds.rs` does the same on a
 * self-hosted server.
 */
import type { SqlDriver } from "./driver.ts";

/** The host's own table: a backup leaves it out, as it says what holds on this instance. */
export const EMBED_TABLE = "sf_embed";
const SCHEMA = "CREATE TABLE IF NOT EXISTS sf_embed (site TEXT PRIMARY KEY) WITHOUT ROWID";

/** The origins an admin listed, in order. */
export function embedSites(sql: SqlDriver): string[] {
  sql.exec(SCHEMA);
  return sql.exec("SELECT site FROM sf_embed ORDER BY site").rows.map(([site]) => String(site));
}

/** Replaces the list. */
export function setEmbedSites(sql: SqlDriver, sites: readonly string[]): void {
  sql.exec(SCHEMA);
  sql.exec("DELETE FROM sf_embed");
  for (const site of sites) sql.exec("INSERT OR IGNORE INTO sf_embed (site) VALUES (?)", [site]);
}
