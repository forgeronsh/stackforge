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
import { fingerprint } from "./digest.ts";
import { SqlFailure, scalar, type SqlCell, type SqlDriver, type SqlParam } from "./driver.ts";
import { quotaRefusal } from "./quota-text.ts";

export type QueryResult = OpResult<"database.query">;
export type Statement = { sql: string; params: SqlValue[] };
export type TrackedStatement = Statement & {
  track?: boolean | undefined;
  /** Writes applied for this read only, then undone (`database.query`, `pending`). */
  pending?: Statement[] | undefined;
};
type TrackedRead = Statement & { digest: string; after?: number | undefined };
export type Batch = {
  statements: Statement[];
  /** The reads the statements were decided on (`database.batch`, `reads`). */
  reads?: { revision: string; queries: TrackedRead[] } | undefined;
};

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

/** What a database may still take (`database_bytes`), in bytes. */
export interface DatabaseRoom {
  /** What it takes now, free pages left out. */
  size(): number;
  max: number;
  /** The app's limit for all its databases, for the message. */
  limit: number;
}

/**
 * What the revisions of a database are made of, kept as long as its connection. `epoch` names the
 * time it has been open: SQLite counts the changes of one connection only, so a count means
 * nothing after a restart, and a revision of another epoch never matches. `undone` is how many of
 * the changes SQLite counted were writes of a read (`pending`), undone at once: SQLite does not
 * take them off its count.
 */
export interface Revisions {
  readonly epoch: string;
  undone: number;
}

export const newRevisions = (): Revisions => ({ epoch: crypto.randomUUID(), undone: 0 });

/** Thrown to leave a transaction with nothing written. */
const UNDO = Symbol("undo");

/** One database resource. `readOnly`: the data domain is granted for reading only. */
export class AppDatabase {
  readonly #driver: SqlDriver;
  readonly #readOnly: boolean;
  readonly #revisions: Revisions;
  readonly #room: DatabaseRoom | null;

  constructor(
    driver: SqlDriver,
    readOnly = false,
    revisions: Revisions = newRevisions(),
    room: DatabaseRoom | null = null,
  ) {
    this.#driver = driver;
    this.#readOnly = readOnly;
    this.#revisions = revisions;
    this.#room = room;
  }

  /** Applies a bundle's migrations, in order, in one transaction. */
  static migrate(driver: SqlDriver, migrations: readonly string[]): void {
    driver.transaction(() => {
      for (const sql of migrations) driver.exec(sql);
    });
  }

  query({ track, pending = [], ...statement }: TrackedStatement): QueryResult {
    if (pending.length > 0) return this.#afterPending(statement, pending, track === true);
    return this.#guarded(() => {
      const result = this.#run(statement, 0);
      return track === true
        ? { ...result, read: { revision: this.#revision(), digest: digestOf(result) } }
        : result;
    });
  }

  /** The rows of a read once `pending` is written, which is then undone. */
  #afterPending(statement: Statement, pending: Statement[], track: boolean): QueryResult {
    const revision = this.#revision();
    const before = this.#changes();
    const seen: QueryResult[] = [];
    try {
      this.#guarded(() => {
        for (const [index, write] of pending.entries()) this.#run(write, index);
        const written = this.#changes();
        seen.push(this.#run(statement, pending.length));
        if (this.#changes() > written) {
          throw new Failure(
            hostError("forbidden_statement", "A query with pending writes only reads."),
          );
        }
        throw UNDO;
      });
    } catch (error) {
      if (error !== UNDO) throw error;
    } finally {
      this.#revisions.undone += this.#changes() - before;
    }
    const result = seen[0]!;
    return track ? { ...result, read: { revision, digest: digestOf(result) } } : result;
  }

  batch({ statements, reads }: Batch): { results: QueryResult[] } {
    return this.#guarded(() => {
      const again = reads === undefined ? [] : this.#toCheck(reads);
      const results: QueryResult[] = [];
      for (let index = 0; index <= statements.length; index += 1) {
        for (const read of again) if ((read.after ?? 0) === index) this.#check(read, index);
        const statement = statements[index];
        if (statement !== undefined) results.push(this.#run(statement, index));
      }
      return { results };
    });
  }

  #changes(): number {
    return Number(scalar(this.#driver.exec("SELECT total_changes()")));
  }

  #revision(): string {
    return `${this.#revisions.epoch}:${this.#changes() - this.#revisions.undone}`;
  }

  /** The reads to make again: none when nothing was written since; refused when none is named. */
  #toCheck(reads: NonNullable<Batch["reads"]>): TrackedRead[] {
    if (reads.revision === this.#revision()) return [];
    if (reads.queries.length === 0) throw changed();
    return reads.queries;
  }

  /** Refuses a batch decided on rows that are no longer the ones there. */
  #check({ sql, params, digest }: TrackedRead, index: number): void {
    if (digestOf(this.#run({ sql, params }, index)) !== digest) throw changed();
  }

  /**
   * One transaction around the work. For data granted for reading only, any row written rolls
   * everything back: a Durable Object cannot set `query_only`, so the count of changes decides.
   * So does work that makes a full database grow; what frees room passes.
   */
  #guarded<T>(work: () => T): T {
    const before = this.#readOnly ? this.#changes() : 0;
    const room = this.#room;
    const size = room?.size() ?? 0;
    return this.#driver.transaction(() => {
      const result = work();
      if (this.#readOnly && this.#changes() > before) {
        throw new Failure(
          hostError("permission_denied", "This statement writes to data granted for reading only."),
        );
      }
      if (room !== null) {
        const after = room.size();
        if (after > size && after > room.max)
          throw new Failure(quotaRefusal("database_bytes", room.limit));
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

function changed(): Failure {
  return new Failure(
    hostError("precondition_failed", "The data this batch was decided on changed meanwhile."),
  );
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
