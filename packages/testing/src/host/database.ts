import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";

import {
  hostError,
  limits,
  type HostError,
  type OpResult,
  type SqlValue,
} from "@stackforge/contracts/host-api";

type QueryResult = OpResult<"database.query">;
type Statement = { sql: string; params: SqlValue[] };

/** Statements an app may not run: the schema changes only through the bundle's migrations. */
const forbidden =
  /^\s*(create|alter|drop|attach|detach|pragma|vacuum|reindex|begin|commit|rollback|savepoint|release)\b/i;

/** Only an insert has a row id of its own; SQLite would repeat the previous one otherwise. */
const inserts = /^\s*(insert|replace)\b/i;

export class Failure extends Error {
  readonly error: HostError;
  constructor(error: HostError) {
    super(error.message);
    this.error = error;
  }
}

/** One database resource of the fake host: SQLite in memory, as the Rust host uses SQLite on disk. */
export class FakeDatabase {
  readonly #db = new DatabaseSync(":memory:");

  constructor(migrations: string[], readOnly = false) {
    for (const sql of migrations) this.#db.exec(sql);
    // A data domain granted for reading only: SQLite itself refuses every write.
    if (readOnly) this.#db.exec("PRAGMA query_only = ON");
  }

  query(statement: Statement): QueryResult {
    return this.#run(statement, 0);
  }

  batch(statements: Statement[]): { results: QueryResult[] } {
    this.#db.exec("BEGIN");
    try {
      const results = statements.map((statement, index) => this.#run(statement, index));
      this.#db.exec("COMMIT");
      return { results };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #run(statement: Statement, index: number): QueryResult {
    if (forbidden.test(statement.sql)) {
      throw new Failure(
        hostError(
          "forbidden_statement",
          `Statement ${index} changes the schema or the transaction; use a migration or a batch.`,
        ),
      );
    }
    if (new TextEncoder().encode(statement.sql).length > limits.sql_bytes) {
      throw new Failure(
        hostError("too_large", `Statement ${index} is longer than ${limits.sql_bytes} bytes.`),
      );
    }
    let prepared: StatementSync;
    try {
      prepared = this.#db.prepare(statement.sql);
      const params = statement.params.map(toSqlite);
      prepared.setReadBigInts(true);
      if (prepared.columns().length > 0) {
        prepared.setReturnArrays(true);
        const rows = prepared.all(...params) as unknown as unknown[][];
        return {
          columns: prepared.columns().map((column) => column.name),
          rows: rows.map((row) => row.map(fromSqlite)),
          meta: {
            changes: 0,
            last_row_id: null,
            rows_read: rows.length,
            rows_written: 0,
            duration_ms: 0,
          },
        };
      }
      const run = prepared.run(...params);
      const changes = Number(run.changes);
      return {
        columns: [],
        rows: [],
        meta: {
          changes,
          last_row_id:
            changes > 0 && inserts.test(statement.sql) ? Number(run.lastInsertRowid) : null,
          rows_read: 0,
          rows_written: changes,
          duration_ms: 0,
        },
      };
    } catch (error) {
      if (error instanceof Failure) throw error;
      const sqlite = error as { errcode?: number; message?: string };
      const text = sqlite.message ?? String(error);
      // SQLITE_CONSTRAINT is 19; extended codes keep it in the low byte.
      // SQLITE_READONLY is 8: the connection is query_only for a domain granted for reading.
      if (typeof sqlite.errcode === "number" && (sqlite.errcode & 0xff) === 8) {
        throw new Failure(
          hostError(
            "permission_denied",
            `Statement ${index} writes to data granted for reading only.`,
          ),
        );
      }
      if (typeof sqlite.errcode === "number" && (sqlite.errcode & 0xff) === 19) {
        throw new Failure(hostError("constraint_failed", `Statement ${index}: ${text}`));
      }
      throw new Failure(hostError("sql_error", `Statement ${index}: ${text}`));
    }
  }
}

function toSqlite(value: SqlValue): SQLInputValue {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null || typeof value === "number" || typeof value === "string") return value;
  if ("$blob" in value) return Buffer.from(value.$blob, "base64");
  return BigInt(value.$bigint);
}

function fromSqlite(value: unknown): SqlValue {
  if (typeof value === "bigint") {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(value)
      : { $bigint: value.toString() };
  }
  if (value instanceof Uint8Array) return { $blob: Buffer.from(value).toString("base64") };
  if (value === null || typeof value === "number" || typeof value === "string") return value;
  throw new Error(`unexpected SQLite value ${String(value)}`);
}
