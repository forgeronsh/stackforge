/**
 * Forgeron Cloud's hosts on Durable Objects (D-044): an App Host per installed app, which runs
 * host-core on its own SQLite, and a Database object per database resource, so that the SQL of
 * an app never reaches the host's tables. The platform worker exports these classes.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import {
  hostError,
  type AuditEvent,
  type HostError,
  type HostReply,
  type RecordingHeader,
} from "@stackforge/contracts/host-api";
import {
  AppDatabase,
  Failure,
  Host,
  HostState,
  type Actor,
  type DatabaseAccess,
  type HostSetup,
  type Mailbox,
} from "@stackforge/host-core";

import { durableSql } from "./sql.ts";

/** The bindings the platform worker gives its hosts. */
export interface HostBindings {
  SF_APP_HOST: DurableObjectNamespace<AppHostObject>;
  SF_DATABASE: DurableObjectNamespace<DatabaseObject>;
}

/**
 * What an installation tells its App Host. `now` fixes the clock (the conformance suite does);
 * `tickets`, `secrets` and `people` are given here until the Org Host serves them.
 */
export interface AppHostConfig {
  setup: HostSetup;
  migrations: Record<string, string[]>;
  now?: string;
  tickets?: Record<string, Actor>;
  secrets?: Record<string, string>;
  people?: Record<string, Mailbox>;
}

/** An App Host config from a recording header: the form the conformance suite speaks. */
export function configFromHeader(header: RecordingHeader): AppHostConfig {
  return {
    setup: {
      app: header.app,
      hostVersion: "0.0.0-cloud",
      resources: header.resources,
      agreements: header.agreements,
      grants: header.grants,
      integrity: header.integrity,
    },
    migrations: Object.fromEntries(
      header.resources
        .filter((r) => r.kind === "database")
        .map((r) => [r.name, r.migrations ?? []]),
    ),
    now: header.now,
    tickets: header.tickets,
    secrets: header.secrets,
    people: header.people,
  };
}

type Outcome<T> = { ok: true; result: T } | { ok: false; error: HostError };

/** One database resource of one app: nothing but the app's own tables. */
export class DatabaseObject extends DurableObject {
  migrate(migrations: string[]): void {
    const driver = durableSql(this.ctx.storage);
    // Applied once: a migration already in place is never run again.
    driver.exec("CREATE TABLE IF NOT EXISTS _sf_migration (n INTEGER PRIMARY KEY)");
    const done = Number(driver.exec("SELECT count(*) FROM _sf_migration").rows[0]?.[0] ?? 0);
    AppDatabase.migrate(driver, migrations.slice(done));
    migrations
      .slice(done)
      .forEach((_, i) => driver.exec("INSERT INTO _sf_migration (n) VALUES (?)", [done + i]));
  }

  run(kind: "query" | "batch", payload: unknown, readOnly: boolean): Outcome<unknown> {
    const db = new AppDatabase(durableSql(this.ctx.storage), readOnly);
    try {
      const result = kind === "query" ? db.query(payload as never) : db.batch(payload as never);
      return { ok: true, result };
    } catch (error) {
      if (error instanceof Failure) return { ok: false, error: error.error };
      throw error;
    }
  }
}

const CONFIG = "CREATE TABLE IF NOT EXISTS sf_config (k TEXT PRIMARY KEY, v TEXT NOT NULL)";
const TICKETS = `CREATE TABLE IF NOT EXISTS sf_ticket (ticket TEXT PRIMARY KEY, kind TEXT NOT NULL,
  id TEXT NOT NULL, expires_at INTEGER)`;
const AUDIT = `CREATE TABLE IF NOT EXISTS sf_audit (seq INTEGER PRIMARY KEY, hash TEXT NOT NULL,
  event TEXT NOT NULL)`;
const MAIL = `CREATE TABLE IF NOT EXISTS sf_outbox (id TEXT PRIMARY KEY, message TEXT NOT NULL)`;

/** The host of one installed app: host-api/1 on the SQLite of this object. */
export class AppHostObject extends DurableObject<HostBindings> {
  #host: Host | null = null;

  constructor(ctx: DurableObjectState, env: HostBindings) {
    super(ctx, env);
    for (const statement of [CONFIG, TICKETS, AUDIT, MAIL]) ctx.storage.sql.exec(statement);
  }

  /** Installs or replaces the configuration; migrates each database. */
  async configure(config: AppHostConfig): Promise<void> {
    const sql = this.ctx.storage.sql;
    sql.exec(
      "INSERT OR REPLACE INTO sf_config (k, v) VALUES ('config', ?)",
      JSON.stringify(config),
    );
    for (const [ticket, actor] of Object.entries(config.tickets ?? {}))
      this.openTicket(ticket, actor);
    for (const [name, migrations] of Object.entries(config.migrations)) {
      await this.#database(name).migrate(migrations);
    }
    this.#host = null;
  }

  /** A ticket for one request or job, until it is closed or expires. */
  openTicket(ticket: string, actor: Actor, ttlSeconds?: number): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_ticket (ticket, kind, id, expires_at) VALUES (?, ?, ?, ?)",
      ticket,
      actor.kind,
      actor.id,
      ttlSeconds === undefined ? null : Date.now() + ttlSeconds * 1000,
    );
  }

  closeTicket(ticket: string): void {
    this.ctx.storage.sql.exec("DELETE FROM sf_ticket WHERE ticket = ?", ticket);
  }

  call(input: unknown): Promise<HostReply> {
    const host = this.#open();
    if (!host) {
      return Promise.resolve({
        ok: false,
        error: hostError("unavailable", "No app is installed on this host yet."),
      });
    }
    return host.call(input);
  }

  audit(): AuditEvent[] {
    return Array.from(
      this.ctx.storage.sql.exec("SELECT event FROM sf_audit ORDER BY seq").raw(),
      (row) => JSON.parse(String(row[0])) as AuditEvent,
    );
  }

  #database(name: string): DurableObjectStub<DatabaseObject> {
    const ns = this.env.SF_DATABASE;
    return ns.get(ns.idFromName(`${this.ctx.id.toString()}/${name}`));
  }

  #open(): Host | null {
    if (this.#host) return this.#host;
    const sql = this.ctx.storage.sql;
    const row = Array.from(sql.exec("SELECT v FROM sf_config WHERE k = 'config'").raw())[0];
    if (!row) return null;
    const config = JSON.parse(String(row[0])) as AppHostConfig;
    const now = () => config.now ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    let counter = 0;
    const nextId = (prefix: string) =>
      config.now === undefined
        ? `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`
        : `${prefix}_${String((counter += 1)).padStart(4, "0")}`;
    const readOnly = new Set(
      config.setup.resources.filter((r) => r.data_mode === "read").map((r) => r.name),
    );
    const call = async (name: string, kind: "query" | "batch", payload: unknown) => {
      const outcome = (await this.#database(name).run(
        kind,
        payload,
        readOnly.has(name),
      )) as Outcome<unknown>;
      if (!outcome.ok) throw new Failure(outcome.error);
      return outcome.result;
    };
    const databases: DatabaseAccess = {
      query: (name, args) => call(name, "query", args),
      batch: (name, statements) => call(name, "batch", statements),
    };
    const last = () =>
      Array.from(sql.exec("SELECT seq, hash FROM sf_audit ORDER BY seq DESC LIMIT 1").raw())[0];
    this.#host = new Host(config.setup, {
      state: new HostState(durableSql(this.ctx.storage), { now, nextId }),
      databases,
      audit: {
        lastHash: () => (last()?.[1] as string | undefined) ?? null,
        nextSeq: () => {
          const top = last();
          return top ? Number(top[0]) + 1 : 0;
        },
        append: (event) => {
          sql.exec(
            "INSERT INTO sf_audit (seq, hash, event) VALUES (?, ?, ?)",
            event.seq,
            event.hash,
            JSON.stringify(event),
          );
        },
      },
      now,
      nextId,
      actor: (ticket) => {
        const found = Array.from(
          sql.exec("SELECT kind, id, expires_at FROM sf_ticket WHERE ticket = ?", ticket).raw(),
        )[0];
        if (!found) return undefined;
        if (found[2] !== null && Number(found[2]) < Date.now()) return undefined;
        return { kind: found[0] as "user" | "job", id: String(found[1]) };
      },
      secret: (name) => config.secrets?.[name],
      person: (id) => config.people?.[id],
      // Until the mail provider is wired (P2-18), the cloud host keeps mail as development does.
      sender: (appId, fromName) => ({ email: `${appId}@apps.localhost`, name: fromName ?? appId }),
      mailStatus: "captured",
      mail: (message) => {
        sql.exec(
          "INSERT INTO sf_outbox (id, message) VALUES (?, ?)",
          message.message_id,
          JSON.stringify({ ...message, attachments: message.attachments.length }),
        );
      },
    });
    return this.#host;
  }
}

/** What the platform puts in the props of an app's capability for one request. */
export interface CapabilityProps {
  /** The name of the App Host (`<org>/<app>`). */
  host: string;
  /** The ticket of this request, opened by the platform; the app never sees it. */
  ticket?: string;
}

/**
 * host-api/1 handed to the code of an app for one request, as an RPC stub in the props of the
 * dispatch: valid only during that request. The ticket is the platform's, never the app's.
 */
export class HostCapability extends WorkerEntrypoint<HostBindings, CapabilityProps> {
  async call(input: unknown): Promise<HostReply> {
    const { host, ticket } = this.ctx.props;
    const ns = this.env.SF_APP_HOST;
    const call =
      typeof input === "object" && input !== null
        ? { ...(input as Record<string, unknown>) }
        : input;
    if (typeof call === "object" && call !== null) {
      const ctx = { ...((call as { ctx?: Record<string, unknown> }).ctx ?? {}) };
      delete ctx.ticket;
      if (ticket !== undefined) ctx.ticket = ticket;
      (call as Record<string, unknown>).ctx =
        Object.keys(ctx).length === 0 ? undefined : { request_id: crypto.randomUUID(), ...ctx };
    }
    return ns.get(ns.idFromName(host)).call(call);
  }
}
