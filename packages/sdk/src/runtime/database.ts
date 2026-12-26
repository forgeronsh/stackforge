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
import {
  limits,
  type HostError,
  type OpArgs,
  type OpResult,
  type SqlValue,
} from "@stackforge/contracts/host-api";

import { StackforgeError } from "../errors.ts";
import { MAIN, fromHostError, sqlParam, sqlValue, type HostSession } from "./host.ts";

/*
 * The app's database, through host-api/1. Reads go out at once. Writes depend on who writes:
 * an action keeps them and sends one `database.batch` when it returns (all or nothing, as D1),
 * a query cannot write, a job step sends its own batch when the step ends.
 *
 * A read goes with the writes kept so far (`pending`): the host applies them, reads, and undoes
 * them. An action sees what it just wrote; nobody else does before it ends.
 *
 * What an action read goes with its batch: the host refuses the batch when one of those reads
 * would now give other rows, so two actions that read the same row cannot both write over it.
 * The engine then runs the action again on the new rows (optimistic concurrency, as Convex and
 * Firestore do; `WriteConflict`).
 */

type Statement = { sql: string; params: SqlValue[] };
type Read = Statement & { digest: string; after?: number };
type Work = NonNullable<OpArgs<"database.batch">["work"]>;
/** What a batch says of the run it is part of: a step it saves, a stop, or that it is the end. */
export type Progress = Pick<
  Work,
  "run" | "step" | "waits" | "park" | "end" | "output" | "error" | "once"
>;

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
  #mode: "batch" | "forbid";
  #ended = false;
  readonly pending: Statement[] = [];
  /** The runs to start with the writes, and the timers that no longer have to run. */
  #start: NonNullable<Work["start"]> = [];
  #cancel: NonNullable<Work["cancel"]> = [];
  /** The events that workflows of the app wait for. */
  #signal: NonNullable<Work["signal"]> = [];
  readonly #session: HostSession;
  /** The reads since the last batch, one per statement and rows; `revision` is the first one's. */
  readonly #reads = new Map<string, Read>();
  #revision: string | undefined;
  #unchecked = false;
  /** Goes up when what was read before no longer decides what comes next. */
  round = 0;
  /** The first write of each batch, when the app has something to say with it: who writes. */
  readonly #opening: (() => Statement) | undefined;
  /** The last writes of each batch, when those it holds call for more. */
  readonly #closing: ((statements: readonly Statement[]) => Statement[]) | undefined;

  constructor(
    session: HostSession,
    mode: "batch" | "forbid",
    opening?: () => Statement,
    closing?: (statements: readonly Statement[]) => Statement[],
  ) {
    this.#session = session;
    this.#mode = mode;
    this.#opening = opening;
    this.#closing = closing;
  }

  get mode(): "batch" | "forbid" {
    return this.#mode;
  }

  /** The code gave its answer and its writes are saved: what still runs (a stream) only reads. */
  end(): void {
    this.#mode = "forbid";
    this.#ended = true;
  }

  #refuse(): never {
    throw new StackforgeError(
      "FORBIDDEN",
      this.#ended
        ? "The response has left, and its writes with it: write through an action, `await call(action, input)`."
        : "A query or a GET route reads only: write from an action.",
    );
  }

  add(statement: Statement): void {
    if (this.mode === "forbid") this.#refuse();
    if (this.pending.length === limits.batch_statements) {
      throw new StackforgeError(
        "TOO_LARGE",
        `An action makes ${limits.batch_statements} writes at most: use insertMany, updateMany or deleteMany, or a job with steps.`,
      );
    }
    if (this.pending.length === 0 && this.#opening !== undefined)
      this.pending.push(this.#opening());
    this.pending.push(statement);
  }

  /** Whether something waits for the next batch. */
  get waits(): boolean {
    const kept = [this.pending, this.#start, this.#cancel, this.#signal];
    return kept.some((list) => list.length > 0);
  }

  #starts(): void {
    if (this.mode === "forbid") this.#refuse();
  }

  /** Starts a run with the writes; says whether it takes the place of one that waits here. */
  start(run: NonNullable<Work["start"]>[number]): boolean {
    this.#starts();
    const moved =
      run.replace === true && run.key !== undefined && this.#forget(run.name, { key: run.key });
    this.#start.push(run);
    return moved;
  }

  /** Tells an event, with the writes, to the workflows that wait for it. */
  signal(event: NonNullable<Work["signal"]>[number]): void {
    this.#signal.push(event);
  }

  /** Whether the writes start the run of this id. */
  starts(id: string): boolean {
    return this.#start.some((run) => run.id === id);
  }

  /** Cancels a timer or a workflow with the writes; says whether it was one that waits here. */
  cancel(name: string, by: { id: string } | { key: string }, kind?: "workflow"): boolean {
    this.#starts();
    this.#cancel.push({ name, ...by, ...(kind === undefined ? {} : { kind }) });
    return this.#forget(name, by);
  }

  #forget(name: string, by: { id?: string; key?: string }): boolean {
    const before = this.#start.length;
    this.#start = this.#start.filter(
      (r) => r.name !== name || (by.id === undefined ? r.key !== by.key : r.id !== by.id),
    );
    return this.#start.length < before;
  }

  /** Gives what takes back everything kept from here: writes, runs started or cancelled, events. */
  mark(): () => void {
    const { length } = this.pending;
    const [start, cancel, signal] = [[...this.#start], [...this.#cancel], [...this.#signal]];
    return () => {
      // Nothing is left of a batch that went out, even refused.
      this.undoTo(Math.min(length, this.pending.length));
      this.#start = [...start];
      this.#cancel = [...cancel];
      this.#signal = [...signal];
    };
  }

  /** Takes back the writes kept since there were `length` of them. */
  undoTo(length: number): void {
    if (length === this.pending.length) return;
    this.pending.length = length;
    this.round += 1;
    // What was read after them can no longer be checked: any write of another is then a conflict.
    this.#unchecked = true;
  }

  /**
   * A read of the app; in a batch, kept to be checked when the batch goes out, unless what it
   * gives may change meanwhile without harm (`track: false`).
   */
  async read(
    sql: string,
    params: SqlValue[],
    { track: wanted = true }: { track?: boolean } = {},
  ): Promise<Rows> {
    const track = wanted && this.mode === "batch";
    const after = this.pending.length;
    const pending = [...this.pending];
    const reply = await this.#session.reply("database.query", MAIN, {
      sql,
      params,
      ...(track ? { track } : {}),
      ...(after > 0 ? { pending } : {}),
    });
    if (!reply.ok)
      throw brokenLink(reply.error, pending) ?? fromHostError("database.query", reply.error);
    const result = reply.result as Rows;
    if (track && result.read !== undefined) {
      const { revision, digest } = result.read;
      this.#revision ??= revision;
      // The same rows read before and after a write are two reads: the write may hide a change.
      this.#reads.set(JSON.stringify([sql, params, digest, after]), {
        sql,
        params,
        digest,
        ...(after > 0 ? { after } : {}),
      });
    }
    return result;
  }

  /** A search, which sees the writes kept so far. Not tracked: the rows read after it are. */
  search(args: Omit<OpArgs<"database.search">, "pending">): Promise<OpResult<"database.search">> {
    const pending = this.pending.length > 0 ? { pending: [...this.pending] } : {};
    return this.#session.call("database.search", MAIN, { ...args, ...pending });
  }

  /**
   * Sends what is pending as one batch, unless what was read since the last one changed. In a
   * run, `progress` goes with it: the host saves the writes and how far the run is together.
   */
  async flush(progress: Progress = {}): Promise<void> {
    const { run: _, ...moves } = progress;
    if (!this.waits && Object.keys(moves).length === 0) return;
    const statements = this.pending.splice(0, this.pending.length);
    const more = this.#closing?.(statements) ?? [];
    // No room left: the next batch that calls for them does it.
    if (statements.length + more.length <= limits.batch_statements) statements.push(...more);
    const start = this.#start.splice(0);
    const cancel = this.#cancel.splice(0);
    const signal = this.#signal.splice(0);
    const work: Work = {
      ...progress,
      ...(start.length === 0 ? {} : { start }),
      ...(cancel.length === 0 ? {} : { cancel }),
      ...(signal.length === 0 ? {} : { signal }),
    };
    const revision = this.#revision;
    const queries = [...this.#reads.values()];
    const unchecked = this.#unchecked;
    this.forgetReads();
    const reply = await this.#session.reply("database.batch", MAIN, {
      statements,
      ...(revision === undefined
        ? {}
        : // Too many to check one by one: any write since the first read is then a conflict.
          {
            reads: {
              revision,
              queries: unchecked || queries.length > limits.batch_reads ? [] : queries,
            },
          }),
      ...(Object.keys(work).length === 0 ? {} : { work }),
    });
    if (reply.ok) return;
    if (reply.error.kind === "precondition_failed") throw new WriteConflict(reply.error);
    const link = brokenLink(reply.error, statements);
    if (link !== undefined) throw link;
    throw fromHostError("database.batch", reply.error);
  }

  /** What was read so far decides nothing that comes next. */
  forgetReads(): void {
    this.#reads.clear();
    this.round += 1;
    this.#unchecked = false;
    this.#revision = undefined;
  }
}

/** A write that a foreign key refused, said from the side that failed. */
function brokenLink(error: HostError, statements: Statement[]): StackforgeError | undefined {
  if (!error.message.includes("FOREIGN KEY constraint failed")) return undefined;
  const index = Number(/^Statement (\d+)/.exec(error.message)?.[1]);
  const [, verb, table] =
    /^(INSERT INTO|UPDATE|DELETE FROM) "([^"]+)"/.exec(statements[index]?.sql ?? "") ?? [];
  if (verb === undefined) return undefined;
  const details = { diagnostic: error.code, data: { table } };
  return verb === "DELETE FROM"
    ? new StackforgeError(
        "CONFLICT",
        `Other rows still point at this row of \`${table}\`: delete them first, or give their relation an \`onDelete\`.`,
        details,
        error,
      )
    : new StackforgeError(
        "INVALID_INPUT",
        `A row of \`${table}\` points at a row that does not exist.`,
        details,
        error,
      );
}

type Rows = OpResult<"database.query">;

export async function select(
  writes: Writes,
  sql: string,
  params: unknown[],
  options?: { track?: boolean },
) {
  const result = await writes.read(sql, params.map(sqlParam), options);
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
    readonly writes: Writes,
    readonly check?: (sql: string) => void,
  ) {}

  async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
    this.check?.(compiled.sql);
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

/** Kysely for one call, on the host. `check` throws when it refuses a statement. */
export function kyselyFor(writes: Writes, check?: (sql: string) => void): Kysely<any> {
  const connection = new HostConnection(writes, check);
  return new Kysely<any>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: () => new HostDriver(connection),
      createIntrospector: (db) => new SqliteIntrospector(db),
      createQueryCompiler: () => new SqliteQueryCompiler(),
    },
  });
}
