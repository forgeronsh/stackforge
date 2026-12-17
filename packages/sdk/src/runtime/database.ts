import {
  Kysely,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from "kysely";
import type { OpResult, SqlValue } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import type { ListOptions, TableRepo } from "../context.ts";
import { FRAMEWORK_COLUMNS, type TableDefinition } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { decodeRow, encode, shapeOf } from "./codec.ts";
import { MAIN, sqlParam, sqlValue, type HostSession } from "./host.ts";

/*
 * The app's database, through host-api/1. Reads go out at once. Writes depend on who writes:
 * an action keeps them and sends one `database.batch` when it returns (all or nothing, as D1),
 * a query cannot write, a job step sends its own batch when the step ends.
 */

type Statement = { sql: string; params: SqlValue[] };

export class Writes {
  readonly mode: "batch" | "forbid";
  readonly pending: Statement[] = [];
  readonly #session: HostSession;

  constructor(session: HostSession, mode: "batch" | "forbid") {
    this.#session = session;
    this.mode = mode;
  }

  add(statement: Statement): void {
    if (this.mode === "forbid") {
      throw new StackforgeError("FORBIDDEN", "A query reads only: write from an action.");
    }
    this.pending.push(statement);
  }

  /** Sends what is pending as one batch. */
  async flush(): Promise<void> {
    if (this.pending.length === 0) return;
    const statements = this.pending.splice(0, this.pending.length);
    await this.#session.call("database.batch", MAIN, { statements });
  }
}

type Rows = OpResult<"database.query">;

async function select(session: HostSession, sql: string, params: unknown[]) {
  const result = await session.call<Rows>("database.query", MAIN, {
    sql,
    params: params.map(sqlParam),
  });
  return result.rows.map((row) =>
    Object.fromEntries(result.columns.map((column, i) => [column, sqlValue(row[i] ?? null)])),
  );
}

const READ = /^\s*(select|with|explain|values)\b/i;

function isRead(query: CompiledQuery): boolean {
  if (query.query.kind === "SelectQueryNode") return true;
  return query.query.kind === "RawNode" && READ.test(query.sql);
}

class HostConnection implements DatabaseConnection {
  constructor(
    readonly session: HostSession,
    readonly writes: Writes,
  ) {}

  async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
    if (isRead(compiled)) {
      return { rows: (await select(this.session, compiled.sql, [...compiled.parameters])) as R[] };
    }
    this.writes.add({ sql: compiled.sql, params: compiled.parameters.map(sqlParam) });
    return { rows: [] };
  }

  // oxlint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new StackforgeError("INTERNAL", "Streaming queries are not available through the host.");
  }
}

class HostDriver implements Driver {
  readonly #connection: HostConnection;
  constructor(connection: HostConnection) {
    this.#connection = connection;
  }
  async init() {}
  async acquireConnection() {
    return this.#connection;
  }
  async beginTransaction(): Promise<void> {
    throw new StackforgeError(
      "INTERNAL",
      "Transactions are not available: the writes of an action already go out as one batch.",
    );
  }
  async commitTransaction() {}
  async rollbackTransaction() {}
  async releaseConnection() {}
  async destroy() {}
}

/** Kysely for one call, on the host. */
export function kyselyFor(session: HostSession, writes: Writes): Kysely<any> {
  const connection = new HostConnection(session, writes);
  return new Kysely<any>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: () => new HostDriver(connection),
      createIntrospector: (db) => new SqliteIntrospector(db),
      createQueryCompiler: () => new SqliteQueryCompiler(),
    },
  });
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** A table of the app, as the context gives it. */
export function tableRepo(
  definition: TableDefinition,
  session: HostSession,
  writes: Writes,
  stamp: () => { now: string; by: string },
): TableRepo<any> {
  const shape = shapeOf(definition.row) ?? {};
  const fields = Object.keys(shape);
  const known = new Set([...fields, ...FRAMEWORK_COLUMNS]);
  const t = quote(definition.name);
  const row = definition.row as z.ZodType<Record<string, unknown> & { id: string }>;

  const read = (raw: Record<string, unknown>) => {
    const decoded = decodeRow(raw, row);
    for (const column of FRAMEWORK_COLUMNS) if (!(column in shape)) delete decoded[column];
    return row.parse(decoded);
  };
  const column = (name: string) => {
    if (!known.has(name)) {
      throw new StackforgeError(
        "INTERNAL",
        `Table \`${definition.name}\` has no column \`${name}\`.`,
      );
    }
    return quote(name);
  };
  const where = (filter: Record<string, unknown> | undefined) => {
    const entries = Object.entries(filter ?? {}).filter(([, v]) => v !== undefined);
    return {
      sql:
        entries.length === 0
          ? ""
          : ` WHERE ${entries.map(([k]) => `${column(k)} = ?`).join(" AND ")}`,
      params: entries.map(([k, v]) => encode(v, shape[k])),
    };
  };
  const values = (input: Record<string, unknown>) => {
    const parsed = row.parse(input) as Record<string, unknown>;
    const { now, by } = stamp();
    const columns = fields.filter((f) => !FRAMEWORK_COLUMNS.includes(f as never));
    const params: SqlValue[] = columns.map((f) => sqlParam(encode(parsed[f], shape[f])));
    return { parsed, columns, params, now, by };
  };

  return {
    async get(id) {
      const found = await this.find(id);
      if (found === null) {
        throw new StackforgeError("NOT_FOUND", `No row \`${id}\` in \`${definition.name}\`.`);
      }
      return found;
    },
    async find(id) {
      const rows = await select(session, `SELECT * FROM ${t} WHERE "id" = ? LIMIT 1`, [id]);
      return rows[0] === undefined ? null : read(rows[0]);
    },
    async list(options: ListOptions<Record<string, unknown>> = {}) {
      const w = where(options.where);
      const order = options.orderBy
        ? ` ORDER BY ${column(options.orderBy[0])} ${options.orderBy[1] === "desc" ? "DESC" : "ASC"}`
        : "";
      const limit =
        options.limit === undefined ? "" : ` LIMIT ${Math.max(0, Math.floor(options.limit))}`;
      const rows = await select(session, `SELECT * FROM ${t}${w.sql}${order}${limit}`, w.params);
      return rows.map(read);
    },
    async count(filter) {
      const w = where(filter);
      const rows = await select(session, `SELECT COUNT(*) AS "n" FROM ${t}${w.sql}`, w.params);
      return Number(rows[0]?.n ?? 0);
    },
    async insert(input) {
      const v = values(input);
      const all = [...v.columns, "createdAt", "updatedAt", "createdBy"];
      writes.add({
        sql: `INSERT INTO ${t} (${all.map(quote).join(", ")}) VALUES (${all.map(() => "?").join(", ")})`,
        params: [...v.params, v.now, v.now, v.by],
      });
      return v.parsed as never;
    },
    async update(input) {
      const v = values(input);
      const set = v.columns.filter((c) => c !== "id");
      writes.add({
        sql: `UPDATE ${t} SET ${[...set, "updatedAt"].map((c) => `${quote(c)} = ?`).join(", ")} WHERE "id" = ?`,
        params: [
          ...set.map((c) => v.params[v.columns.indexOf(c)] ?? null),
          v.now,
          String(v.parsed.id),
        ],
      });
      return v.parsed as never;
    },
    async save(input) {
      const v = values(input);
      const all = [...v.columns, "createdAt", "updatedAt", "createdBy"];
      const set = [...v.columns.filter((c) => c !== "id"), "updatedAt"];
      writes.add({
        sql:
          `INSERT INTO ${t} (${all.map(quote).join(", ")}) VALUES (${all.map(() => "?").join(", ")}) ` +
          `ON CONFLICT ("id") DO UPDATE SET ${set.map((c) => `${quote(c)} = excluded.${quote(c)}`).join(", ")}`,
        params: [...v.params, v.now, v.now, v.by],
      });
      return v.parsed as never;
    },
    async delete(id) {
      writes.add({ sql: `DELETE FROM ${t} WHERE "id" = ?`, params: [id] });
    },
  };
}
