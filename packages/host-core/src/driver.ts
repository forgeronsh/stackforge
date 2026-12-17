/**
 * What host-core needs of a SQLite connection. Both targets give one synchronously: `node:sqlite`
 * (the in-memory host of tests) and the storage of a Durable Object (`ctx.storage.sql`).
 */

/** A value SQLite hands back: integers outside ±2^53 come as bigint where the driver can. */
export type SqlCell = null | number | bigint | string | Uint8Array;

/** A value to bind. Booleans are bound as 1 or 0 by host-core, never by the driver. */
export type SqlParam = null | number | bigint | string | Uint8Array;

export interface SqlRows {
  columns: string[];
  rows: SqlCell[][];
}

/** Why a statement failed, as SQLite says it. */
export type SqlFailureKind = "constraint" | "readonly" | "not_authorized" | "error";

/** Thrown by a driver for a statement SQLite refused. */
export class SqlFailure extends Error {
  readonly kind: SqlFailureKind;
  constructor(kind: SqlFailureKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface SqlDriver {
  /** Runs one statement with its bound values. Throws `SqlFailure` when SQLite refuses it. */
  exec(sql: string, params?: readonly SqlParam[]): SqlRows;
  /** Runs `body` in one transaction: an exception rolls every write back. */
  transaction<T>(body: () => T): T;
}

/** The first column of the first row, or null. */
export function scalar(rows: SqlRows): SqlCell {
  return rows.rows[0]?.[0] ?? null;
}
