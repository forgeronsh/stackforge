/**
 * A database resource of host-api/1 on a SQLite driver: the statements an app may run, the values
 * it may bind, the replies and the refusals, the same on every host written in TypeScript.
 */
import { hostError, limits, type OpResult, type SqlValue } from "@stackforge/contracts/host-api";

import { byteLength, fromBase64, toBase64 } from "./bytes.ts";
import { fingerprint } from "./digest.ts";
import { SqlFailure, scalar, type SqlCell, type SqlDriver, type SqlParam } from "./driver.ts";
import { Failure } from "./failure.ts";
import { WorkStore, type Work } from "./work.ts";

export type QueryResult = OpResult<"database.query">;
export type Statement = { sql: string; params: SqlValue[] };
export type TrackedStatement = Statement & { track?: boolean | undefined };
export type Batch = {
  statements: Statement[];
  /** The reads the statements were decided on (`database.batch`, `reads`). */
  reads?: { revision: string; queries: (Statement & { digest: string })[] } | undefined;
  /** The runs that start, move on or end with the statements. */
  work?: Work | undefined;
};

/** Statements an app may not run: the schema changes only through the bundle's migrations. */
const forbidden =
  /^\s*(create|alter|drop|attach|detach|pragma|vacuum|reindex|begin|commit|rollback|savepoint|release)\b/i;

/** The host's own tables beside the app's: its migrations, its runs. */
const hidden = /\b_sf_/i;

/** Only an insert has a row id of its own; SQLite would repeat the previous one otherwise. */
const inserts = /^\s*(insert|replace)\b/i;

/**
 * One database resource. `readOnly`: the data domain is granted for reading only. `epoch` names
 * the time the database has been open: SQLite counts the changes of one connection only, so a
 * count means nothing after a restart, and a revision of another epoch never matches.
 */
export class AppDatabase {
  readonly #driver: SqlDriver;
  readonly #readOnly: boolean;
  readonly #epoch: string;
  #runs: WorkStore | undefined;

  constructor(driver: SqlDriver, readOnly = false, epoch: string = crypto.randomUUID()) {
    this.#driver = driver;
    this.#readOnly = readOnly;
    this.#epoch = epoch;
  }

  /** Applies a bundle's migrations, in order, in one transaction. */
  static migrate(driver: SqlDriver, migrations: readonly string[]): void {
    driver.transaction(() => {
      for (const sql of migrations) driver.exec(sql);
    });
  }

  query({ track, ...statement }: TrackedStatement): QueryResult {
    return this.#guarded(() => {
      const result = this.#run(statement, 0);
      return track === true
        ? { ...result, read: { revision: this.#revision(), digest: digestOf(result) } }
        : result;
    });
  }

  batch({ statements, reads, work }: Batch, now: number): { results: QueryResult[] } {
    // Before the transaction: it may create its tables.
    const runs = work === undefined ? undefined : this.#work();
    return this.#guarded(() => {
      if (reads !== undefined) this.#check(reads);
      const results = statements.map((statement, index) => this.#run(statement, index));
      if (work !== undefined) runs?.apply(work, now);
      return { results };
    });
  }

  /** The run of a name by its id, or the last one of its key. */
  run(by: Parameters<WorkStore["find"]>[0]): ReturnType<WorkStore["find"]> {
    return this.#work().find(by);
  }

  #work(): WorkStore {
    return (this.#runs ??= new WorkStore(this.#driver));
  }

  #changes(): number {
    return Number(scalar(this.#driver.exec("SELECT total_changes()")));
  }

  #revision(): string {
    return `${this.#epoch}:${this.#changes()}`;
  }

  /** Refuses a batch decided on rows that are no longer the ones there. */
  #check(reads: NonNullable<Batch["reads"]>): void {
    if (reads.revision === this.#revision()) return;
    const holds =
      reads.queries.length > 0 &&
      reads.queries.every(
        ({ digest, ...query }, index) => digestOf(this.#run(query, index)) === digest,
      );
    if (!holds) {
      throw new Failure(
        hostError("precondition_failed", "The data this batch was decided on changed meanwhile."),
      );
    }
  }

  /**
   * One transaction around the work. For data granted for reading only, any row written rolls
   * everything back: a Durable Object cannot set `query_only`, so the count of changes decides.
   */
  #guarded<T>(work: () => T): T {
    const before = this.#readOnly ? this.#changes() : 0;
    return this.#driver.transaction(() => {
      const result = work();
      if (this.#readOnly && this.#changes() > before) {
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
    if (hidden.test(statement.sql)) {
      throw new Failure(
        hostError("forbidden_statement", `Statement ${index} names a table of the host.`),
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

/** The rows of a read as one mark: compared only with a mark made here. */
function digestOf(result: QueryResult): string {
  return fingerprint(JSON.stringify([result.columns, result.rows]));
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
