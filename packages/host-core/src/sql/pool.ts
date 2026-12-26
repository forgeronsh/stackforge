/** The open connections of one app to its databases. */
import { hostError, limits } from "@stackforge/contracts/host-api";

import { toBase64 } from "../bytes.ts";
import { Failure } from "../failure.ts";
import { SqlConnection } from "./connection.ts";
import { checkStatement, type SqlEngine } from "./statement.ts";
import type { SqlAnswer, SqlParam } from "./value.ts";
import { type SqlChannel, unavailable } from "./wire.ts";

/** Where a database is: what the address of its connector says. */
export interface DatabaseAddress {
  engine: SqlEngine;
  host: string;
  port: number;
  database: string;
}

/** One statement of an app, once the host checked where it goes. */
export interface DatabaseQuery extends DatabaseAddress {
  user: string;
  password: string;
  /** Whether the connector declares `write`. */
  write: boolean;
  sql: string;
  params: readonly SqlParam[];
}

/** Opens a connection to an address, in clear: `startTls` checks the certificate for its name. */
type Dial = (address: { host: string; port: number }) => SqlChannel;

/** How many statements run at once on a database; the others wait. */
const AT_ONCE = 4;

interface Known {
  running: number;
  idle: SqlConnection[];
  waiting: (() => void)[];
  closing: ReturnType<typeof setTimeout> | undefined;
}

export class Databases {
  readonly #known = new Map<string, Known>();
  readonly #dial: Dial;
  readonly #idleMs: number;

  /** `idleMs`: how long an unused connection stays open. */
  constructor(dial: Dial, idleMs: number) {
    this.#dial = dial;
    this.#idleMs = idleMs;
  }

  async query(query: DatabaseQuery): Promise<SqlAnswer> {
    const { sql, params, ...where } = query;
    checkStatement(where.engine, sql, where.write);
    const key = JSON.stringify(where);
    let known = this.#known.get(key);
    if (known === undefined) {
      known = { running: 0, idle: [], waiting: [], closing: undefined };
      this.#known.set(key, known);
    }
    clearTimeout(known.closing);
    if (known.running >= AT_ONCE) await new Promise<void>((go) => known.waiting.push(go));
    else known.running += 1;
    try {
      return await this.#run(known, where, sql, params);
    } finally {
      const next = known.waiting.shift();
      if (next !== undefined) next();
      else {
        known.running -= 1;
        if (known.running === 0) this.#rest(key, known);
      }
    }
  }

  async #run(
    known: Known,
    where: Omit<DatabaseQuery, "sql" | "params">,
    sql: string,
    params: readonly SqlParam[],
  ): Promise<SqlAnswer> {
    let connection = known.idle.pop();
    while (connection?.channel.closed === true) connection = known.idle.pop();
    const channel = connection?.channel ?? this.#dial(where);
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      channel.close();
    }, limits.call_timeout_ms);
    try {
      connection ??= await SqlConnection.open(where.engine, channel, {
        ...where,
        tlsRequired: true,
        nonce: toBase64(crypto.getRandomValues(new Uint8Array(18))),
      });
      return await connection.query(sql, params);
    } catch (error) {
      if (late) throw new Failure(hostError("timeout", "The database did not answer in time."));
      throw Failure.is(error)
        ? error
        : unavailable("The database cannot be reached, or its certificate is not trusted.");
    } finally {
      clearTimeout(timer);
      if (connection?.reusable === true && !channel.closed) known.idle.push(connection);
      else channel.close();
    }
  }

  /** Closes the connections that nobody uses for a while. */
  #rest(key: string, known: Known): void {
    known.closing = setTimeout(() => {
      this.#known.delete(key);
      for (const { channel } of known.idle) channel.close();
    }, this.#idleMs);
  }
}
