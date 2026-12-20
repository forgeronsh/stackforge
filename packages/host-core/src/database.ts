/**
 * A database resource of host-api/1 on a SQLite driver: the statements an app may run, the values
 * it may bind, the replies and the refusals, the same on every host written in TypeScript.
 */
import {
  hostError,
  limits,
  type HostError,
  type OpResult,
  type SqlValue,
} from "@stackforge/contracts/host-api";

import { byteLength, fromBase64, toBase64 } from "./bytes.ts";
import { SqlFailure, scalar, type SqlCell, type SqlDriver, type SqlParam } from "./driver.ts";

export type QueryResult = OpResult<"database.query">;
export type Statement = { sql: string; params: SqlValue[] };

/** Statements an app may not run: the schema changes only through the bundle's migrations. */
const forbidden =
  /^\s*(create|alter|drop|attach|detach|pragma|vacuum|reindex|begin|commit|rollback|savepoint|release)\b/i;

/** Only an insert has a row id of its own; SQLite would repeat the previous one otherwise. */
const inserts = /^\s*(insert|replace)\b/i;

/** A refusal of the host, thrown inside host-core and turned into a reply at the edge. */
export class Failure extends Error {
  readonly error: HostError;
  constructor(error: HostError) {
    super(error.message);
    this.error = error;
    Object.defineProperty(this, FAILURE, { value: true });
  }

  /**
   * Whether `error` is a Failure, also one made by another copy of this package (an app's tests
   * may load host-core twice: through the SDK and through the testing package).
   */
  static is(error: unknown): error is Failure {
    return (
      error instanceof Failure ||
      (typeof error === "object" && error !== null && FAILURE in error && "error" in error)
    );
  }
}

const FAILURE = Symbol.for("stackforge.host-failure");

/** One database resource. `readOnly`: the data domain is granted for reading only. */
export class AppDatabase {
  readonly #driver: SqlDriver;
  readonly #readOnly: boolean;

  constructor(driver: SqlDriver, readOnly = false) {
    this.#driver = driver;
    this.#readOnly = readOnly;
  }

  /** Applies a bundle's migrations, in order, in one transaction. */
  static migrate(driver: SqlDriver, migrations: readonly string[]): void {
    driver.transaction(() => {
      for (const sql of migrations) driver.exec(sql);
    });
  }

  query(statement: Statement): QueryResult {
    return this.#guarded(() => this.#run(statement, 0));
  }

  batch(statements: Statement[]): { results: QueryResult[] } {
    return this.#guarded(() => ({
      results: statements.map((statement, index) => this.#run(statement, index)),
    }));
  }

  /**
   * One transaction around the work. For data granted for reading only, any row written rolls
   * everything back: a Durable Object cannot set `query_only`, so the count of changes decides.
   */
  #guarded<T>(work: () => T): T {
    const before = this.#readOnly ? Number(scalar(this.#driver.exec("SELECT total_changes()"))) : 0;
    return this.#driver.transaction(() => {
      const result = work();
      if (this.#readOnly && Number(scalar(this.#driver.exec("SELECT total_changes()"))) > before) {
        throw new Failure(
          hostError("permission_denied", "This statement writes to data granted for reading only."),
        );
      }
      return result;
    });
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
    if (byteLength(statement.sql) > limits.sql_bytes) {
      throw new Failure(
        hostError("too_large", `Statement ${index} is longer than ${limits.sql_bytes} bytes.`),
      );
    }
    try {
      const { columns, rows } = this.#driver.exec(statement.sql, statement.params.map(toSqlite));
      if (columns.length > 0) {
        return {
          columns,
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
      const after = this.#driver.exec("SELECT changes(), last_insert_rowid()").rows[0] ?? [];
      const changes = Number(after[0] ?? 0);
      return {
        columns: [],
        rows: [],
        meta: {
          changes,
          last_row_id: changes > 0 && inserts.test(statement.sql) ? Number(after[1]) : null,
          rows_read: 0,
          rows_written: changes,
          duration_ms: 0,
        },
      };
    } catch (error) {
      if (!(error instanceof SqlFailure)) throw error;
      if (error.kind === "readonly") {
        throw new Failure(
          hostError(
            "permission_denied",
            `Statement ${index} writes to data granted for reading only.`,
          ),
        );
      }
      if (error.kind === "not_authorized") {
        throw new Failure(
          hostError("forbidden_statement", `Statement ${index} is not allowed: ${error.message}`),
        );
      }
      if (error.kind === "constraint") {
        throw new Failure(hostError("constraint_failed", `Statement ${index}: ${error.message}`));
      }
      throw new Failure(hostError("sql_error", `Statement ${index}: ${error.message}`));
    }
  }
}

function toSqlite(value: SqlValue): SqlParam {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null || typeof value === "number" || typeof value === "string") return value;
  if ("$blob" in value) return fromBase64(value.$blob);
  return BigInt(value.$bigint);
}

function fromSqlite(value: SqlCell): SqlValue {
  if (typeof value === "bigint") {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(value)
      : { $bigint: value.toString() };
  }
  if (value instanceof Uint8Array) return { $blob: toBase64(value) };
  return value;
}
