/**
 * The SQLite of a Durable Object as a host-core driver. Checked in workerd (December 2026): it
 * refuses BEGIN, SAVEPOINT and most PRAGMAs (SQLITE_AUTH), returns BLOBs as ArrayBuffer, cannot
 * bind a bigint and reads every integer as a JavaScript number.
 */
import { SqlFailure, type SqlCell, type SqlDriver, type SqlParam } from "@stackforge/host-core";

/** What this driver needs of `ctx.storage`: its `sql` and `transactionSync`. */
export interface DurableSqlStorage {
  sql: {
    exec(
      query: string,
      ...bindings: unknown[]
    ): {
      columnNames: string[];
      raw(): Iterable<unknown[]>;
    };
  };
  transactionSync<T>(body: () => T): T;
}

function bind(value: SqlParam): unknown {
  if (typeof value !== "bigint") return value;
  // Workers cannot bind a bigint: a safe one goes as a number, a larger one as its digits, which
  // an INTEGER column turns back into an integer.
  return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
    ? Number(value)
    : value.toString();
}

function read(value: unknown): SqlCell {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
    // The value already lost its last digits: refuse rather than answer a wrong number.
    throw new SqlFailure(
      "error",
      "An integer outside ±2^53 cannot be read exactly on this host; store it as text.",
    );
  }
  return value as SqlCell;
}

function failure(error: unknown): SqlFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("SQLITE_CONSTRAINT")) return new SqlFailure("constraint", message);
  if (message.includes("SQLITE_READONLY")) return new SqlFailure("readonly", message);
  if (message.includes("SQLITE_AUTH") || message.includes("transaction()"))
    return new SqlFailure("not_authorized", message);
  return new SqlFailure("error", message);
}

export function durableSql(storage: DurableSqlStorage): SqlDriver {
  return {
    exec(sql, params = []) {
      let cursor: ReturnType<DurableSqlStorage["sql"]["exec"]>;
      let rows: unknown[][];
      try {
        cursor = storage.sql.exec(sql, ...params.map(bind));
        // Read the whole cursor now: a cursor kept across an await has no snapshot isolation.
        rows = Array.from(cursor.raw());
      } catch (error) {
        throw failure(error);
      }
      return { columns: [...cursor.columnNames], rows: rows.map((row) => row.map(read)) };
    },
    transaction: (body) => storage.transactionSync(body),
  };
}
