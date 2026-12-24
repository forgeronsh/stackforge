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
import { limits, type OpArgs, type OpResult, type SqlValue } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import type { ListOptions, TableRepo } from "../context.ts";
import { FRAMEWORK_COLUMNS, type TableDefinition } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { decodeRow, encode, shapeOf } from "./codec.ts";
import { MAIN, fromHostError, sqlParam, sqlValue, type HostSession } from "./host.ts";

/*
 * The app's database, through host-api/1. Reads go out at once. Writes depend on who writes:
 * an action keeps them and sends one `database.batch` when it returns (all or nothing, as D1),
 * a query cannot write, a job step sends its own batch when the step ends.
 *
 * What an action read goes with its batch: the host refuses the batch when one of those reads
 * would now give other rows, so two actions that read the same row cannot both write over it.
 * The engine then runs the action again on the new rows (optimistic concurrency, as Convex and
 * Firestore do; `WriteConflict`).
 */

type Statement = { sql: string; params: SqlValue[] };
type Read = Statement & { digest: string };
type Work = NonNullable<OpArgs<"database.batch">["work"]>;
/** What a batch says of the run it is part of: a step it saves, or that these are its last writes. */
export type Progress = Pick<Work, "run" | "step" | "end">;

/** The batch was decided on rows that changed meanwhile. The engine runs the code again. */
export class WriteConflict extends StackforgeError {
  constructor(cause?: unknown) {
    super(
      "CONFLICT",
      "The data changed while this was running, and nothing was saved. Try again.",
      {},
      cause,
    );
  }
}

export class Writes {
  readonly mode: "batch" | "forbid";
  readonly pending: Statement[] = [];
  /** The runs to start with the writes, and the timers that no longer have to run. */
  #start: NonNullable<Work["start"]> = [];
  #cancel: NonNullable<Work["cancel"]> = [];
  readonly #session: HostSession;
  /** The reads since the last batch, one per statement and rows; `revision` is the first one's. */
  readonly #reads = new Map<string, Read>();
  #revision: string | undefined;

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

  /** Whether something waits for the next batch. */
  get waits(): boolean {
    return this.pending.length + this.#start.length + this.#cancel.length > 0;
  }

  #starts(): void {
    if (this.mode === "forbid")
      throw new StackforgeError("FORBIDDEN", "A query starts nothing: do it from an action.");
  }

  /** Starts a run with the writes; says whether it takes the place of one that waits here. */
  start(run: NonNullable<Work["start"]>[number]): boolean {
    this.#starts();
    const moved =
      run.replace === true && run.key !== undefined && this.#forget(run.name, { key: run.key });
    this.#start.push(run);
    return moved;
  }

  /** Cancels a timer with the writes; says whether it was one that waits here. */
  cancel(name: string, by: { id: string } | { key: string }): boolean {
    this.#starts();
    this.#cancel.push({ name, ...by });
    return this.#forget(name, by);
  }

  #forget(name: string, by: { id?: string; key?: string }): boolean {
    const before = this.#start.length;
    this.#start = this.#start.filter(
      (r) => r.name !== name || (by.id === undefined ? r.key !== by.key : r.id !== by.id),
    );
    return this.#start.length < before;
  }

  /** A read of the app; in a batch, kept to be checked when the batch goes out. */
  async read(sql: string, params: SqlValue[]): Promise<Rows> {
    const track = this.mode === "batch";
    const result = await this.#session.call<Rows>("database.query", MAIN, {
      sql,
      params,
      ...(track ? { track } : {}),
    });
    if (track && result.read !== undefined) {
      const { revision, digest } = result.read;
      this.#revision ??= revision;
      this.#reads.set(JSON.stringify([sql, params, digest]), { sql, params, digest });
    }
    return result;
  }

  /**
   * Sends what is pending as one batch, unless what was read since the last one changed. In a
   * run, `progress` goes with it: the host saves the writes and how far the run is together.
   */
  async flush(progress: Progress = {}): Promise<void> {
    const moves = progress.step !== undefined || progress.end === true;
    if (!this.waits && !moves) return;
    const statements = this.pending.splice(0, this.pending.length);
    const start = this.#start.splice(0);
    const cancel = this.#cancel.splice(0);
    const work: Work = {
      ...progress,
      ...(start.length === 0 ? {} : { start }),
      ...(cancel.length === 0 ? {} : { cancel }),
    };
    const revision = this.#revision;
    const queries = [...this.#reads.values()];
    this.forgetReads();
    const reply = await this.#session.reply("database.batch", MAIN, {
      statements,
      ...(revision === undefined
        ? {}
        : // Too many to check one by one: any write since the first read is then a conflict.
          { reads: { revision, queries: queries.length > limits.batch_reads ? [] : queries } }),
      ...(Object.keys(work).length === 0 ? {} : { work }),
    });
    if (reply.ok) return;
    if (reply.error.kind === "precondition_failed") throw new WriteConflict(reply.error);
    throw fromHostError("database.batch", reply.error);
  }

  /** What was read so far decides nothing that comes next. */
  forgetReads(): void {
    this.#reads.clear();
    this.#revision = undefined;
  }
}

type Rows = OpResult<"database.query">;

async function select(writes: Writes, sql: string, params: unknown[]) {
  const result = await writes.read(sql, params.map(sqlParam));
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
  constructor(readonly writes: Writes) {}

  async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
    if (isRead(compiled)) {
      return { rows: (await select(this.writes, compiled.sql, [...compiled.parameters])) as R[] };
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
export function kyselyFor(writes: Writes): Kysely<any> {
  const connection = new HostConnection(writes);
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
          : ` WHERE ${entries.map(([k, v]) => `${column(k)} ${v === null ? "IS NULL" : "= ?"}`).join(" AND ")}`,
      params: entries.filter(([, v]) => v !== null).map(([k, v]) => encode(v, shape[k])),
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
      const rows = await select(writes, `SELECT * FROM ${t} WHERE "id" = ? LIMIT 1`, [id]);
      return rows[0] === undefined ? null : read(rows[0]);
    },
    async list(options: ListOptions<Record<string, unknown>> = {}) {
      const w = where(options.where);
      const order = options.orderBy
        ? ` ORDER BY ${column(options.orderBy[0])} ${options.orderBy[1] === "desc" ? "DESC" : "ASC"}`
        : "";
      const limit =
        options.limit === undefined ? "" : ` LIMIT ${Math.max(0, Math.floor(options.limit))}`;
      const rows = await select(writes, `SELECT * FROM ${t}${w.sql}${order}${limit}`, w.params);
      return rows.map(read);
    },
    async count(filter) {
      const w = where(filter);
      const rows = await select(writes, `SELECT COUNT(*) AS "n" FROM ${t}${w.sql}`, w.params);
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
