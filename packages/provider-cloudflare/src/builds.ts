/**
 * Forgeron Cloud's Builds service (P2-19): one Durable Object per build, and with it one
 * container, so one fresh VM that builds once. It keeps the source until the build runs, the
 * builder's events as they come, and the bundle; it checks the bundle and writes the release
 * statement. It holds no key: the Seal Worker (`seal-worker.ts`) reads the build here, signs it
 * with the release key only it holds, and gives the seal back (`sealRecordedBuild`).
 */
import { DurableObject } from "cloudflare:workers";
import {
  BUNDLE_SIGNATURE,
  ReleaseStatementSchema,
  SIGNATURE_FORMAT,
} from "@stackforge/contracts/bundle";

import { r2BackupStore, type BackupStore } from "./backup.ts";
import {
  containerRunner,
  inspectBundle,
  requestProblem,
  type BuildEvent,
  type BuildFailure,
  type BuildRequest,
  type BuildRunner,
} from "./build.ts";
import type { BuildSeal } from "./seal.ts";
import { readZip } from "./zip.ts";

/** The bindings of the Builds service. */
export interface BuildsBindings {
  /** Where sources and bundles are kept (R2): bundles outgrow a Durable Object's rows. */
  SF_BUILD_BUCKET?: R2Bucket;
  /** The npm registry, through a Worker that only lets reads of packages through. */
  SF_REGISTRY?: Fetcher;
}

export type BuildState = "queued" | "running" | "built" | "sealed" | "failed";

export interface BuildStatus {
  id: string;
  state: BuildState;
  request: BuildRequest;
  /** RFC 3339. */
  createdAt: string;
  finishedAt: string | null;
  /** `sha256:` of the bundle's bundle.json, once built. */
  digest: string | null;
  failure: { reason: BuildFailure | "builder_error"; detail?: string } | null;
  /** The seal's index in the public log, once sealed. */
  logIndex: number | null;
  events: number;
}

export type StartRefusal = "exists" | "invalid_request" | "too_large" | "no_store";

/** The largest source accepted, gzipped. */
export const SOURCE_BYTES = 32 * 1024 * 1024;
/** Events kept per build, and the size of one. */
const EVENTS = 5000;
const EVENT_BYTES = 8192;

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const rfc3339 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export class BuildObject extends DurableObject<BuildsBindings> {
  constructor(ctx: DurableObjectState, env: BuildsBindings) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS build (one INTEGER PRIMARY KEY CHECK (one = 1),
      id TEXT NOT NULL, state TEXT NOT NULL, request TEXT NOT NULL, created_at TEXT NOT NULL,
      finished_at TEXT, digest TEXT, statement TEXT, seal TEXT, log_index INTEGER, failure TEXT)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS build_event (seq INTEGER PRIMARY KEY,
      at TEXT NOT NULL, body TEXT NOT NULL)`);
  }

  /** What runs the build: the container that comes with this object. */
  protected runner(): BuildRunner {
    const container = this.ctx.container;
    if (container === undefined) throw new Error("This Durable Object has no container.");
    return containerRunner(container, {
      ...(this.env.SF_REGISTRY === undefined
        ? {}
        : { registry: this.env.SF_REGISTRY, moreHosts: ["github.com"] }),
    });
  }

  /** Where the source and the bundle are kept. */
  protected store(): BackupStore | null {
    return this.env.SF_BUILD_BUCKET === undefined ? null : r2BackupStore(this.env.SF_BUILD_BUCKET);
  }

  #row(): Record<string, unknown> | null {
    const cursor = this.ctx.storage.sql.exec(
      "SELECT id, state, request, created_at, finished_at, digest, statement, seal, log_index, failure FROM build",
    );
    return (cursor.toArray()[0] as Record<string, unknown> | undefined) ?? null;
  }

  #set(fields: Record<string, string | null>): void {
    const names = Object.keys(fields);
    this.ctx.storage.sql.exec(
      `UPDATE build SET ${names.map((n) => `${n} = ?`).join(", ")}`,
      ...names.map((n) => fields[n]),
    );
  }

  #event(event: BuildEvent): void {
    let body = JSON.stringify(event);
    if (body.length > EVENT_BYTES)
      body = JSON.stringify({ event: "truncated", head: body.slice(0, EVENT_BYTES - 64) });
    const count = Number(
      this.ctx.storage.sql.exec("SELECT count(*) AS n FROM build_event").one().n,
    );
    if (count >= EVENTS) return;
    this.ctx.storage.sql.exec(
      "INSERT INTO build_event (at, body) VALUES (?, ?)",
      rfc3339(Date.now()),
      body,
    );
  }

  /**
   * Records a build of `source` (a gzipped tar) for `request` and plans it at once. `id` names
   * the build, and this object: the account service picks it.
   */
  async start(
    id: string,
    request: BuildRequest,
    source: Uint8Array<ArrayBuffer>,
  ): Promise<{ ok: true } | { ok: false; reason: StartRefusal; detail?: string }> {
    if (this.#row() !== null) return { ok: false, reason: "exists" };
    if (!ID.test(id)) return { ok: false, reason: "invalid_request", detail: "id" };
    const problem = requestProblem(request);
    if (problem !== null) return { ok: false, reason: "invalid_request", detail: problem };
    if (source.byteLength > SOURCE_BYTES) return { ok: false, reason: "too_large" };
    const store = this.store();
    if (store === null) return { ok: false, reason: "no_store" };
    await store.put(`sources/${id}.tgz`, source);
    this.ctx.storage.sql.exec(
      "INSERT INTO build (one, id, state, request, created_at) VALUES (1, ?, 'queued', ?, ?)",
      id,
      JSON.stringify(request),
      rfc3339(Date.now()),
    );
    await this.ctx.storage.setAlarm(Date.now());
    return { ok: true };
  }

  override async alarm(): Promise<void> {
    await this.run();
  }

  /** Runs the build if it waits; the alarm calls it. Gives where the build is. */
  async run(): Promise<BuildStatus | null> {
    const row = this.#row();
    if (row === null || row.state !== "queued") return this.status();
    const id = String(row.id);
    const request = JSON.parse(String(row.request)) as BuildRequest;
    this.#set({ state: "running" });
    const fail = (reason: BuildFailure | "builder_error", detail?: string) =>
      this.#set({
        state: "failed",
        finished_at: rfc3339(Date.now()),
        failure: JSON.stringify(detail === undefined ? { reason } : { reason, detail }),
      });
    const store = this.store();
    const source = await store?.get(`sources/${id}.tgz`);
    if (store === null || source === null || source === undefined) {
      fail("builder_error", "the source is gone");
      return this.status();
    }
    let archive: Uint8Array<ArrayBuffer> | null;
    try {
      archive = await this.runner().run(source, (event) => this.#event(event));
    } catch (error) {
      fail("builder_error", error instanceof Error ? error.message : String(error));
      await store.delete([`sources/${id}.tgz`]);
      return this.status();
    }
    await store.delete([`sources/${id}.tgz`]);
    if (archive === null) {
      fail("build_failed");
      return this.status();
    }
    const at = Date.now();
    const checked = await inspectBundle(archive, request, { id, at: rfc3339(at) });
    if (!checked.ok) {
      fail(checked.reason, checked.detail);
      return this.status();
    }
    await store.put(`bundles/${id}.sfb`, archive);
    this.#set({
      state: "built",
      finished_at: rfc3339(at),
      digest: checked.digest,
      statement: JSON.stringify(checked.statement),
    });
    return this.status();
  }

  /** Where the build is. */
  status(): BuildStatus | null {
    const row = this.#row();
    if (row === null) return null;
    const events = Number(
      this.ctx.storage.sql.exec("SELECT count(*) AS n FROM build_event").one().n,
    );
    return {
      id: String(row.id),
      state: row.state as BuildState,
      request: JSON.parse(String(row.request)) as BuildRequest,
      createdAt: String(row.created_at),
      finishedAt: row.finished_at === null ? null : String(row.finished_at),
      digest: row.digest === null ? null : String(row.digest),
      failure:
        row.failure === null ? null : (JSON.parse(String(row.failure)) as BuildStatus["failure"]),
      logIndex: row.log_index === null ? null : Number(row.log_index),
      events,
    };
  }

  /** The builder's events after the `after`-th, at most `limit`, for the developer's terminal. */
  events(after = 0, limit = 500): { seq: number; at: string; event: BuildEvent }[] {
    return this.ctx.storage.sql
      .exec(
        "SELECT seq, at, body FROM build_event WHERE seq > ? ORDER BY seq LIMIT ?",
        after,
        Math.min(Math.max(limit, 1), 1000),
      )
      .toArray()
      .map((r) => ({
        seq: Number(r.seq),
        at: String(r.at),
        event: JSON.parse(String(r.body)) as BuildEvent,
      }));
  }

  /** What the Seal Worker reads: the state, the digest and the statement this service wrote. */
  record(): { state: string; digest: string | null; statement: unknown } | null {
    const row = this.#row();
    if (row === null) return null;
    return {
      state: String(row.state),
      digest: row.digest === null ? null : String(row.digest),
      statement: row.statement === null ? null : (JSON.parse(String(row.statement)) as unknown),
    };
  }

  /**
   * Keeps the build seal the Seal Worker made, once: it must be a build seal of the statement
   * recorded here, word for word. `logIndex` is where the public log holds it.
   */
  attachSeal(
    seal: BuildSeal,
    logIndex?: number,
  ): { ok: true } | { ok: false; reason: "not_built" | "other_statement" } {
    const row = this.#row();
    if (row === null || row.state !== "built" || row.statement === null)
      return { ok: false, reason: "not_built" };
    let sealed: string;
    try {
      const payload = Uint8Array.from(atob(seal.dsseEnvelope.payload), (c) => c.charCodeAt(0));
      sealed = JSON.stringify(
        ReleaseStatementSchema.parse(JSON.parse(new TextDecoder().decode(payload))),
      );
    } catch {
      return { ok: false, reason: "other_statement" };
    }
    const recorded = JSON.stringify(
      ReleaseStatementSchema.parse(JSON.parse(String(row.statement))),
    );
    if (seal.role !== "build" || sealed !== recorded)
      return { ok: false, reason: "other_statement" };
    this.#set({ state: "sealed", seal: JSON.stringify(seal) });
    if (logIndex !== undefined)
      this.ctx.storage.sql.exec("UPDATE build SET log_index = ?", logIndex);
    return { ok: true };
  }

  /**
   * The sealed bundle's files, signature.json with the build seal among them: what an Org Host
   * installs. `null` until the build is sealed.
   */
  async files(): Promise<Record<string, Uint8Array<ArrayBuffer>> | null> {
    const row = this.#row();
    const store = this.store();
    if (row === null || row.state !== "sealed" || store === null) return null;
    const archive = await store.get(`bundles/${String(row.id)}.sfb`);
    if (archive === null) return null;
    const read = await readZip(archive);
    if (!read.ok) return null;
    const files = Object.fromEntries(read.files);
    files[BUNDLE_SIGNATURE] = new TextEncoder().encode(
      JSON.stringify({
        format: SIGNATURE_FORMAT,
        subject: String(row.digest),
        signatures: [JSON.parse(String(row.seal)) as BuildSeal],
      }),
    );
    return files;
  }
}
