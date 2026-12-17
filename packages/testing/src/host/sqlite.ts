import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { SqlFailure, type SqlDriver, type SqlParam, type SqlRows } from "@stackforge/host-core";

/** A SQLite driver for host-core on `node:sqlite`, in memory: the store of the fake host. */
export function memorySqlite(): SqlDriver {
  const db = new DatabaseSync(":memory:");
  let depth = 0;
  return {
    exec(sql: string, params: readonly SqlParam[] = []): SqlRows {
      try {
        const statement = db.prepare(sql);
        statement.setReadBigInts(true);
        const columns = statement.columns().map((column) => column.name);
        if (columns.length === 0) {
          statement.run(...(params as SQLInputValue[]));
          return { columns, rows: [] };
        }
        statement.setReturnArrays(true);
        const rows = statement.all(...(params as SQLInputValue[])) as unknown as SqlRows["rows"];
        return { columns, rows };
      } catch (error) {
        const sqlite = error as { errcode?: number; message?: string };
        const code = typeof sqlite.errcode === "number" ? sqlite.errcode & 0xff : -1;
        // SQLITE_CONSTRAINT 19, SQLITE_READONLY 8, SQLITE_AUTH 23.
        const kind =
          code === 19
            ? "constraint"
            : code === 8
              ? "readonly"
              : code === 23
                ? "not_authorized"
                : "error";
        throw new SqlFailure(kind, sqlite.message ?? String(error));
      }
    },
    transaction<T>(body: () => T): T {
      const name = `sf_${depth}`;
      depth += 1;
      db.exec(`SAVEPOINT ${name}`);
      try {
        const result = body();
        db.exec(`RELEASE ${name}`);
        return result;
      } catch (error) {
        db.exec(`ROLLBACK TO ${name}`);
        db.exec(`RELEASE ${name}`);
        throw error;
      } finally {
        depth -= 1;
      }
    },
  };
}
