/**
 * Forgeron Cloud's deploys (C7, P2-20): one Durable Object per deploy, which carries it from the
 * upload to the version live in the Organization. It waits for the files it lacks, packs the
 * source for the Builds service, follows the build, has it sealed, waits for the developer's own
 * seal, then hands the sealed bundle to the Org Host, which checks it, migrates and switches. It
 * keeps the deploy's steps and events, for `stackforge deploy` to draw.
 */
import { euStub } from "./jurisdiction.ts";
import { DurableObject } from "cloudflare:workers";
import {
  BUNDLE_SIGNATURE,
  SIGNATURE_FORMAT,
  type ReleaseStatement,
  type SignatureEntry,
} from "@stackforge/contracts/bundle";
import type { Deploy, DeployEvent, DeployRequest, DeployState } from "@stackforge/contracts/deploy";
import { DEPLOY_TRANSITIONS } from "@stackforge/contracts/deploy";
import { toBase64 } from "@stackforge/host-core";

import { inspectBundle, type BuildRequest, type BuildEvent } from "./build.ts";
import type { BuildObject } from "./builds.ts";
import { addSeal } from "./seal.ts";
import type SealService from "./seal-worker.ts";
import type { InstallResult, OrgHostObject } from "./org.ts";
import { appOrigin, mainPlace, type Place } from "./address.ts";
import { gzipTar } from "./tar.ts";
import { readZip } from "./zip.ts";

/** Where the files of deploys are kept, by digest (`blobs/<hex>`): shared by every deploy. */
export interface BlobStore {
  has(key: string): Promise<boolean>;
  put(key: string, bytes: Uint8Array<ArrayBuffer>): Promise<void>;
  get(key: string): Promise<Uint8Array<ArrayBuffer> | null>;
}

export const r2BlobStore = (bucket: R2Bucket): BlobStore => ({
  has: async (key) => (await bucket.head(key)) !== null,
  put: async (key, bytes) => {
    await bucket.put(key, bytes);
  },
  get: async (key) => {
    const object = await bucket.get(key);
    return object === null ? null : new Uint8Array(await object.arrayBuffer());
  },
});

export const blobKey = (digest: string) => `blobs/${digest.replace(/^sha256:/, "")}`;

/** An object's methods as a stub reaches them: each answers a promise. */
type Remote<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never;
};

/** What a deploy calls of its build. */
export type DeployBuild = Remote<
  Pick<BuildObject, "start" | "status" | "events" | "record" | "attachSeal" | "files">
>;

/** What a deploy (and the deploy API) calls of the Org Host. */
export type DeployOrgHost = Remote<
  Pick<
    OrgHostObject,
    | "install"
    | "installState"
    | "installHistory"
    | "rollbackInstall"
    | "recordDeploy"
    | "deploys"
    | "readTelemetry"
    | "appQuotas"
    | "appEmbeds"
    | "appPause"
    | "setAppPause"
    | "settleHeldMails"
    | "removedApps"
    | "removalPlan"
    | "removeApp"
    | "putBackApp"
    | "erasePerson"
    | "exportPerson"
    | "retention"
    | "holds"
    | "setHold"
    | "auditDays"
    | "agreements"
    | "agreementAsked"
    | "setAgreement"
    | "setAuditDays"
    | "appMails"
    | "mailSender"
    | "setMailSender"
    | "testMail"
    | "chatChannels"
    | "connectChat"
    | "testChat"
    | "mailChoices"
    | "chooseMail"
    | "smsSettings"
    | "connectSms"
    | "setSmsLimit"
    | "testSms"
    | "blockedAddresses"
    | "unblockMail"
    | "developerMode"
    | "setDeveloperMode"
    | "isolation"
    | "setIsolation"
    | "aiOverview"
    | "setAi"
    | "machines"
    | "changeMachine"
    | "webhooksOut"
    | "changeWebhook"
    | "companySignIn"
    | "changeCompany"
    | "settings"
    | "changeSetting"
  >
>;

/** The bindings of the deploys. */
export interface DeployBindings {
  SF_BLOB_BUCKET?: R2Bucket;
  SF_BUILD?: DurableObjectNamespace<BuildObject>;
  SF_ORG_HOST?: DurableObjectNamespace<OrgHostObject>;
  SF_DEPLOY?: DurableObjectNamespace<DeployObject>;
  /** The Seal Worker (`forgeron-seal`, `seal-worker.ts`), the only holder of the key. */
  SF_SEAL?: Service<SealService>;
}

/** How long the developer has to seal a built bundle (C7). */
export const SEAL_MINUTES = 10;
/** How often a deploy looks at its build while it runs, in ms. */
const POLL_MS = 500;
const EVENTS = 5000;
const STEPS = [
  "upload",
  "install-deps",
  "analyze",
  "build",
  "seal",
  "check",
  "migrate",
  "install",
] as const;
type StepName = (typeof STEPS)[number];
type StepState = "pending" | "running" | "done" | "failed" | "skipped";
type Step = { name: StepName; state: StepState; startedAt?: string; endedAt?: string };

const rfc3339 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const FINAL = new Set<DeployState>(["live", "failed", "cancelled", "superseded"]);

/** What makes a deploy: the request, who asked, and where its page and addresses are. */
export interface NewDeploy {
  id: string;
  account: string;
  identity: string;
  request: DeployRequest;
  /** The instance it goes to. */
  place: Place;
  /** The domain Forgeron Cloud serves Organizations under. */
  domain: string;
  /** The deploy's page. */
  url: string;
  /** The digests not yet in the blob store. */
  missing: string[];
}

/** What a rollback did, as the Org Host said. */
export interface RolledBack {
  id: string;
  account: string;
  identity: string;
  place: Place;
  app: string;
  to: string;
  url: string;
  domain: string;
  result: InstallResult;
}

/** A version live in one instance, to install as it is, sealed, in another. */
export interface Promoted {
  id: string;
  account: string;
  identity: string;
  place: Place;
  app: string;
  /** The deploy that brought it, which keeps its files. */
  source: string;
  url: string;
  domain: string;
}

type Row = Record<string, unknown>;

export class DeployObject extends DurableObject<DeployBindings> {
  constructor(ctx: DurableObjectState, env: DeployBindings) {
    super(ctx, env);
    ctx.storage.sql
      .exec(`CREATE TABLE IF NOT EXISTS deploy (one INTEGER PRIMARY KEY CHECK (one = 1),
      id TEXT NOT NULL, account TEXT NOT NULL, identity TEXT NOT NULL, organization TEXT NOT NULL,
      app TEXT NOT NULL, kind TEXT NOT NULL, distribution TEXT NOT NULL, state TEXT NOT NULL,
      request TEXT, domain TEXT NOT NULL, url TEXT NOT NULL, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, missing TEXT NOT NULL, steps TEXT NOT NULL, needs TEXT,
      bundle TEXT, version TEXT, error TEXT, build_seq INTEGER NOT NULL DEFAULT 0,
      publisher TEXT, confirmed TEXT NOT NULL DEFAULT '[]')`);
    // Where it goes (`Place`), absent from the deploys made before instances: the main one. And
    // the deploy a promoted version comes from.
    for (const column of ["place", "source"])
      try {
        ctx.storage.sql.exec(`ALTER TABLE deploy ADD COLUMN ${column} TEXT`);
      } catch {
        // the column is there already
      }
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS deploy_event (seq INTEGER PRIMARY KEY,
      body TEXT NOT NULL)`);
  }

  /** The files of deploys; the tests give their own. */
  protected blobs(): BlobStore | null {
    return this.env.SF_BLOB_BUCKET === undefined ? null : r2BlobStore(this.env.SF_BLOB_BUCKET);
  }

  /** The build of this deploy: one per deploy, named after it. */
  protected build(name: string): DeployBuild {
    const ns = this.env.SF_BUILD;
    if (ns === undefined)
      throw new Error(
        "Forgeron Cloud builds nothing yet here: no Builds service is bound (SF_BUILD).",
      );
    return ns.get(ns.idFromName(name)) as unknown as DeployBuild;
  }

  protected orgHost(org: string): DeployOrgHost {
    const ns = this.env.SF_ORG_HOST;
    if (ns === undefined) throw new Error("No Org Host is bound (SF_ORG_HOST).");
    return euStub(ns, org) as unknown as DeployOrgHost;
  }

  /** The instance this deploy goes to. */
  place(): Place {
    const row = this.#row();
    if (row === null) throw new Error("There is no such deploy.");
    return row.place === null
      ? mainPlace(String(row.organization))
      : (JSON.parse(String(row.place)) as Place);
  }

  /**
   * Has the Seal Worker (`SF_SEAL`) seal the build `name`: the build seal, or why not. Without
   * one, a built bundle cannot go further.
   */
  protected async sealBuild(name: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const seal = this.env.SF_SEAL;
    if (seal === undefined) return { ok: false, reason: "no Seal Worker is bound" };
    const sealed = await seal.seal(name);
    return sealed.ok ? { ok: true } : { ok: false, reason: sealed.reason };
  }

  #row(): Row | null {
    return (
      (this.ctx.storage.sql.exec("SELECT * FROM deploy").toArray()[0] as Row | undefined) ?? null
    );
  }

  #set(fields: Record<string, string | number | null>): void {
    const names = [...Object.keys(fields), "updated_at"];
    const values = [...Object.values(fields), rfc3339(Date.now())];
    this.ctx.storage.sql.exec(
      `UPDATE deploy SET ${names.map((n) => `${n} = ?`).join(", ")}`,
      ...values,
    );
  }

  #emit(event: Record<string, unknown>): void {
    const count = Number(
      this.ctx.storage.sql.exec("SELECT count(*) AS n FROM deploy_event").one().n,
    );
    if (count >= EVENTS && event.type === "log") return;
    const seq = count + 1;
    this.ctx.storage.sql.exec(
      "INSERT INTO deploy_event (seq, body) VALUES (?, ?)",
      seq,
      JSON.stringify({ seq, at: rfc3339(Date.now()), ...event }),
    );
  }

  #steps(): Step[] {
    const row = this.#row();
    return row === null ? [] : (JSON.parse(String(row.steps)) as Step[]);
  }

  /** Moves one step, and says so in the events. */
  #step(name: StepName, state: StepState): void {
    const steps = this.#steps();
    const step = steps.find((s) => s.name === name);
    if (step === undefined || step.state === state) return;
    const now = rfc3339(Date.now());
    step.state = state;
    if (state === "running") step.startedAt = now;
    if (state === "done" || state === "failed" || state === "skipped") {
      step.startedAt ??= now;
      step.endedAt = now;
    }
    this.#set({ steps: JSON.stringify(steps) });
    this.#emit({ type: "step", step });
  }

  /** Moves the deploy, only as C7 allows, and says so in the events. */
  #state(next: DeployState, needs?: Record<string, unknown>): void {
    const row = this.#row();
    if (row === null) return;
    const current = String(row.state) as DeployState;
    if (current === next) return;
    if (!DEPLOY_TRANSITIONS[current].includes(next))
      throw new Error(`A deploy cannot go from ${current} to ${next}.`);
    this.#set({ state: next, needs: needs === undefined ? null : JSON.stringify(needs) });
    this.#emit({ type: "state", state: next, ...(needs === undefined ? {} : { needs }) });
  }

  #fail(code: string, message: string, step?: StepName, state: DeployState = "failed"): void {
    if (step !== undefined) this.#step(step, "failed");
    for (const s of this.#steps())
      if (s.state === "running") this.#step(s.name, "failed");
      else if (s.state === "pending") this.#step(s.name, "skipped");
    this.#set({ error: JSON.stringify({ code, message }) });
    this.#state(state);
  }

  /** Records a new deploy, waiting for the files it lacks. */
  create(input: NewDeploy): Deploy {
    if (this.#row() !== null) return this.view();
    const now = rfc3339(Date.now());
    const { request } = input;
    const steps: Step[] = STEPS.map((name) => ({ name, state: "pending" }));
    this.ctx.storage.sql.exec(
      `INSERT INTO deploy (one, id, account, identity, organization, app, kind, distribution, state,
        request, domain, url, created_at, updated_at, missing, steps)
       VALUES (1, ?, ?, ?, ?, ?, 'deploy', ?, 'uploading', ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.account,
      input.identity,
      request.organization,
      request.app,
      request.from.distribution,
      JSON.stringify(request),
      input.domain,
      input.url,
      now,
      now,
      JSON.stringify(input.missing),
      JSON.stringify(steps),
    );
    this.#set({ place: JSON.stringify(input.place) });
    this.#emit({ type: "state", state: "uploading" });
    this.#step("upload", "running");
    return this.view();
  }

  /** Records a rollback the Org Host already ran: it went live, or it did not. */
  rolledBack(input: RolledBack): Deploy {
    if (this.#row() !== null) return this.view();
    const now = rfc3339(Date.now());
    const steps: Step[] = (["check", "migrate", "install"] as const).map((name) => ({
      name,
      state: "pending",
    }));
    this.ctx.storage.sql.exec(
      `INSERT INTO deploy (one, id, account, identity, organization, app, kind, distribution, state,
        domain, url, created_at, updated_at, missing, steps, version)
       VALUES (1, ?, ?, ?, ?, ?, 'rollback', 'internal', 'queued', ?, ?, ?, ?, '[]', ?, ?)`,
      input.id,
      input.account,
      input.identity,
      input.place.organization,
      input.app,
      input.domain,
      input.url,
      now,
      now,
      JSON.stringify(steps),
      input.to,
    );
    this.#set({ place: JSON.stringify(input.place) });
    this.#emit({ type: "state", state: "queued" });
    const result = input.result;
    if (!result.ok) {
      this.#fail(result.code, [result.message, ...result.details].join(" "), "check");
      return this.view();
    }
    this.#step("check", "done");
    this.#state("installing");
    this.#step("migrate", "skipped");
    this.#step("install", "done");
    if (result.version !== undefined) this.#set({ version: result.version });
    this.#state("live");
    return this.view();
  }

  /**
   * Installs in one instance the version another deploy brought to another: its files as they
   * are, both seals in them. The Org Host checks them as for any deploy.
   */
  async promoted(input: Promoted): Promise<Deploy> {
    if (this.#row() !== null) return this.view();
    const source = await this.source(input.source).view();
    const now = rfc3339(Date.now());
    const steps: Step[] = (["check", "migrate", "install"] as const).map((name) => ({
      name,
      state: "pending",
    }));
    this.ctx.storage.sql.exec(
      `INSERT INTO deploy (one, id, account, identity, organization, app, kind, distribution, state,
        domain, url, created_at, updated_at, missing, steps, bundle, version, place, source)
       VALUES (1, ?, ?, ?, ?, ?, 'deploy', ?, 'queued', ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`,
      input.id,
      input.account,
      input.identity,
      input.place.organization,
      input.app,
      source.distribution,
      input.domain,
      input.url,
      now,
      now,
      JSON.stringify(steps),
      JSON.stringify(source.bundle ?? null),
      source.version ?? null,
      JSON.stringify(input.place),
      input.source,
    );
    this.#emit({ type: "state", state: "queued" });
    await this.#install();
    return this.view();
  }

  /** Another deploy, by its id. */
  protected source(id: string): Remote<Pick<DeployObject, "view" | "sealed">> {
    const ns = this.env.SF_DEPLOY;
    if (ns === undefined) throw new Error("No deploys are bound (SF_DEPLOY).");
    return ns.get(ns.idFromName(id)) as unknown as Remote<Pick<DeployObject, "view" | "sealed">>;
  }

  /** Who may read and move this deploy: the account that made it. */
  owner(): string | null {
    const row = this.#row();
    return row === null ? null : String(row.account);
  }

  /** Looks again at what is missing, now that files may have come. */
  async #missing(): Promise<string[]> {
    const row = this.#row();
    if (row === null) return [];
    const store = this.blobs();
    const before = JSON.parse(String(row.missing)) as string[];
    if (store === null) return before;
    const left: string[] = [];
    for (const digest of before) if (!(await store.has(blobKey(digest)))) left.push(digest);
    if (left.length !== before.length) this.#set({ missing: JSON.stringify(left) });
    return left;
  }

  /** Starts the build once every file is there (SF7003 otherwise). */
  async start(): Promise<
    { ok: true; deploy: Deploy } | { ok: false; code: string; message: string; missing?: string[] }
  > {
    const row = this.#row();
    if (row === null) return { ok: false, code: "SF7001", message: "There is no such deploy." };
    if (row.state !== "uploading") return { ok: true, deploy: this.view() };
    const missing = await this.#missing();
    if (missing.length > 0)
      return {
        ok: false,
        code: "SF7003",
        message: `${missing.length} file(s) are not uploaded yet.`,
        missing,
      };
    const request = JSON.parse(String(row.request)) as DeployRequest;
    const store = this.blobs();
    if (store === null) {
      this.#fail("SF7009", "Forgeron Cloud keeps no files (SF_BLOB_BUCKET).", "upload");
      return { ok: true, deploy: this.view() };
    }
    if (request.from.kind === "bundle") {
      await this.#takeBundle(request, request.from.bundle.digest, store);
      return { ok: true, deploy: this.view() };
    }
    const files: [string, Uint8Array][] = [];
    for (const file of request.from.files) {
      const bytes = await store.get(blobKey(file.digest));
      if (bytes === null) {
        this.#fail("SF7003", `${file.path} is gone from the store.`, "upload");
        return { ok: true, deploy: this.view() };
      }
      files.push([file.path, bytes]);
    }
    const source = await gzipTar(files);
    this.#step("upload", "done");
    this.#state("queued");
    const buildRequest = this.#release(request, "internal");
    let build: DeployBuild;
    try {
      build = this.build(this.#buildName());
    } catch (error) {
      this.#fail("SF7004", error instanceof Error ? error.message : String(error), "install-deps");
      return { ok: true, deploy: this.view() };
    }
    const started = await build.start(this.#buildName(), buildRequest, source);
    if (!started.ok) {
      this.#fail(
        "SF7004",
        `The build could not start: ${started.reason}${started.detail ? ` (${started.detail})` : ""}.`,
        "install-deps",
      );
      return { ok: true, deploy: this.view() };
    }
    this.#state("building");
    this.#step("install-deps", "running");
    await this.ctx.storage.setAlarm(Date.now() + POLL_MS);
    return { ok: true, deploy: this.view() };
  }

  /** What the release says: the app, its owner, and the Organization it is for. */
  #release(request: DeployRequest, distribution: "internal" | "development"): BuildRequest {
    const [owner = ""] = request.app.split(".");
    return {
      app: request.app,
      owner: {
        kind: owner === request.organization ? "organization" : "person",
        handle: owner,
      },
      distribution,
      signedFor: request.organization,
      requestedBy: String(this.#row()?.identity),
    };
  }

  /**
   * A development version: the bundle built on the developer's computer, read and checked here.
   * Forgeron Cloud writes its statement and never seals it: the developer's seal is the only one.
   */
  async #takeBundle(request: DeployRequest, digest: string, store: BlobStore): Promise<void> {
    const row = this.#row();
    const archive = await store.get(blobKey(digest));
    if (row === null) return;
    if (archive === null) {
      this.#fail("SF7003", "The bundle is gone from the store.", "upload");
      return;
    }
    const checked = await inspectBundle(
      new Uint8Array(archive),
      this.#release(request, "development"),
      { id: this.#buildName(), at: rfc3339(Date.now()) },
      { identity: String(row.account), via: "workstation" },
    );
    if (!checked.ok) {
      const detail = checked.detail === undefined ? "" : ` (${checked.detail})`;
      this.#fail("SF7001", `The bundle cannot be used: ${checked.reason}${detail}.`, "upload");
      return;
    }
    // `builtAt` is Forgeron's word on a bundle it seals: it does not seal this one.
    const { builtAt: _, ...predicate } = checked.statement.predicate;
    this.#step("upload", "done");
    this.#state("queued");
    for (const step of ["install-deps", "analyze", "build"] as const) this.#step(step, "skipped");
    this.#step("seal", "running");
    await this.#askSeal(checked.digest, archive.length, { ...checked.statement, predicate });
  }

  /** The build's name: the deploy's id, as the Builds service writes ids. */
  #buildName(): string {
    return String(this.#row()?.id ?? "").toLowerCase();
  }

  override async alarm(): Promise<void> {
    await this.advance();
  }

  /** Moves the deploy as far as it can go without the developer; the alarm calls it. */
  async advance(): Promise<Deploy> {
    const row = this.#row();
    if (row === null) throw new Error("There is no such deploy.");
    const state = String(row.state) as DeployState;
    if (state === "building") await this.#follow(row);
    else if (state === "waiting-seal") {
      const needs = JSON.parse(String(row.needs ?? "{}")) as { seal?: { expiresAt: string } };
      if (needs.seal !== undefined && Date.parse(needs.seal.expiresAt) <= Date.now())
        this.#fail("SF7005", "The bundle was not sealed in time.", "seal", "cancelled");
    } else if (state === "waiting-approval") await this.#approved();
    return this.view();
  }

  /** Copies the build's events, and goes on when it ended. */
  async #follow(row: Row): Promise<void> {
    const build = this.build(this.#buildName());
    let after = Number(row.build_seq);
    for (const { seq, event } of await build.events(after, 500)) {
      after = seq;
      this.#builderEvent(event);
    }
    this.ctx.storage.sql.exec("UPDATE deploy SET build_seq = ?", after);
    const status = await build.status();
    if (status === null || status.state === "queued" || status.state === "running") {
      await this.ctx.storage.setAlarm(Date.now() + POLL_MS);
      return;
    }
    if (status.state === "failed") {
      const detail = status.failure?.detail ? `: ${status.failure.detail}` : "";
      this.#fail("SF7004", `The build failed (${status.failure?.reason ?? "unknown"})${detail}.`);
      return;
    }
    for (const step of ["install-deps", "analyze", "build"] as const) this.#step(step, "done");
    // The developer built it too and says which bundle they got: the rebuild must be the same
    // (C9, Builds optional), or Forgeron Cloud would seal a bundle it did not check.
    const asked = JSON.parse(String(row.request)) as DeployRequest;
    const built = asked.from.kind === "source" ? asked.from.built?.digest : undefined;
    if (built !== undefined && status.digest !== built) {
      this.#fail(
        "SF7012",
        `The rebuild from your source gives ${status.digest ?? "no bundle"}, not ${built}: build again from the files you send, with the lockfile.`,
        "build",
      );
      return;
    }
    this.#step("seal", "running");
    if (status.state === "built") {
      const sealed = await this.sealBuild(this.#buildName());
      if (!sealed.ok) {
        this.#fail("SF7009", `Forgeron Cloud could not seal the build: ${sealed.reason}.`, "seal");
        return;
      }
    }
    const record = await build.record();
    if (record === null || record.digest === null || record.statement === null) {
      this.#fail("SF7009", "The sealed build has no statement.", "seal");
      return;
    }
    const files = await build.files();
    const size = Object.values(files ?? {}).reduce((n, b) => n + b.length, 0);
    await this.#askSeal(record.digest, size, record.statement as ReleaseStatement);
  }

  /** Waits for the developer's seal on `statement`, of the bundle `digest`. */
  async #askSeal(digest: string, size: number, statement: ReleaseStatement): Promise<void> {
    const bytes = new TextEncoder().encode(JSON.stringify(statement));
    this.#set({
      bundle: JSON.stringify({ digest, size: Math.max(size, 1) }),
      version: statement.predicate.app.version,
    });
    const expiresAt = rfc3339(Date.now() + SEAL_MINUTES * 60_000);
    this.#state("waiting-seal", {
      seal: { bundle: digest, statement: toBase64(bytes), expiresAt },
    });
    await this.ctx.storage.setAlarm(Date.parse(expiresAt) + 1000);
  }

  /** One line of the builder, as a step or a log line of the deploy. */
  #builderEvent(event: BuildEvent): void {
    if (event.event === "builder" && typeof event.step === "string") {
      const ok = event.status !== "fail";
      if (event.step === "install") {
        this.#step("install-deps", ok ? "done" : "failed");
        if (ok) this.#step("analyze", "running");
      } else if (event.step === "build") {
        this.#step("install-deps", "done");
        this.#step("analyze", ok ? "done" : "failed");
        this.#step("build", ok ? "done" : "failed");
      }
      if (typeof event.detail === "string")
        this.#emit({
          type: "log",
          step: event.step === "build" ? "build" : "install-deps",
          stream: "stderr",
          line: event.detail.slice(0, 8192),
        });
      return;
    }
    const line = typeof event.line === "string" ? event.line : JSON.stringify(event);
    this.#emit({ type: "log", step: "build", stream: "stdout", line: line.slice(0, 8192) });
  }

  /**
   * The developer's seal on the built bundle (role publisher). The account service has checked
   * that the device that signed it is the one that asks.
   */
  async seal(
    entry: SignatureEntry,
  ): Promise<{ ok: true; deploy: Deploy } | { ok: false; code: string; message: string }> {
    const row = this.#row();
    if (row === null || row.state !== "waiting-seal")
      return { ok: false, code: "SF7005", message: "This deploy does not wait for a seal." };
    const needs = JSON.parse(String(row.needs ?? "{}")) as {
      seal?: { statement: string; expiresAt: string };
    };
    if (needs.seal === undefined || Date.parse(needs.seal.expiresAt) <= Date.now()) {
      this.#fail("SF7005", "The bundle was not sealed in time.", "seal", "cancelled");
      return { ok: false, code: "SF7005", message: "The bundle was not sealed in time." };
    }
    if (entry.role !== "publisher" || entry.dsseEnvelope.payload !== needs.seal.statement)
      return { ok: false, code: "SF6003", message: "The seal is not of this bundle's statement." };
    this.#set({ publisher: JSON.stringify(entry) });
    this.#step("seal", "done");
    await this.#install();
    return { ok: true, deploy: this.view() };
  }

  /** The destructive migrations the developer accepts, by name. */
  async confirm(
    names: string[],
  ): Promise<{ ok: true; deploy: Deploy } | { ok: false; code: string; message: string }> {
    const row = this.#row();
    if (row === null || row.state !== "waiting-confirmation")
      return {
        ok: false,
        code: "SF7006",
        message: "This deploy does not wait for a confirmation.",
      };
    const needs = JSON.parse(String(row.needs ?? "{}")) as {
      confirm?: { migrations: { name: string }[] };
    };
    const wanted = (needs.confirm?.migrations ?? []).map((m) => m.name);
    const missing = wanted.filter((name) => !names.includes(name));
    if (missing.length > 0)
      return {
        ok: false,
        code: "SF7006",
        message: `Confirm every destructive migration: ${missing.join(", ")}.`,
      };
    this.#set({ confirmed: JSON.stringify(wanted) });
    await this.#install();
    return { ok: true, deploy: this.view() };
  }

  /** Stops a deploy that is not final. */
  cancel(): Deploy {
    const row = this.#row();
    if (row !== null && !FINAL.has(String(row.state) as DeployState) && row.state !== "installing")
      this.#fail("SF7010", "The deploy was cancelled.", undefined, "cancelled");
    return this.view();
  }

  /** The files of the sealed bundle, both seals in its signature.json; `null` before them. */
  async sealed(): Promise<Record<string, Uint8Array<ArrayBuffer>> | null> {
    const row = this.#row();
    if (row === null) return null;
    if (row.source !== null) return this.source(String(row.source)).sealed();
    if (row.publisher === null) return null;
    const files = await this.#bundleFiles(row);
    if (files === null) return null;
    return addSeal(files, JSON.parse(String(row.publisher)) as SignatureEntry);
  }

  /** The bundle's files, with the seals it has before the developer's. */
  async #bundleFiles(row: Row): Promise<Record<string, Uint8Array<ArrayBuffer>> | null> {
    const { from } = JSON.parse(String(row.request)) as DeployRequest;
    if (from.kind === "source") return this.build(this.#buildName()).files();
    const archive = await this.blobs()?.get(blobKey(from.bundle.digest));
    const read = archive ? await readZip(new Uint8Array(archive)) : null;
    if (read === null || !read.ok) return null;
    const subject = (JSON.parse(String(row.bundle)) as { digest: string }).digest;
    const unsealed = { format: SIGNATURE_FORMAT, subject, signatures: [] };
    return {
      ...Object.fromEntries(read.files),
      [BUNDLE_SIGNATURE]: new TextEncoder().encode(JSON.stringify(unsealed)),
    };
  }

  /** The sealed bundle to the Org Host. */
  async #install(): Promise<void> {
    const row = this.#row();
    if (row === null) return;
    this.#step("check", "running");
    const files = await this.sealed();
    if (files === null) {
      this.#fail("SF7009", "The sealed bundle is gone.", "check");
      return;
    }
    const confirmed = JSON.parse(String(row.confirmed)) as string[];
    const result = await this.orgHost(this.place().storage).install(files, {
      confirmed,
      publisher: String(row.account),
    });
    this.#installed(result);
  }

  #installed(result: InstallResult): void {
    const row = this.#row();
    if (row === null) return;
    if (!result.ok) {
      if (result.code === "SF7006") {
        this.#step("check", "done");
        this.#state("waiting-confirmation", {
          confirm: {
            migrations: result.details.map((name) => ({
              name,
              destructive: true,
              effects: [
                row.distribution === "development"
                  ? "runs on the live data, and no build of Forgeron checked it"
                  : "marked destructive by the app: rows or columns it removes are lost",
              ],
            })),
          },
        });
        return;
      }
      this.#fail(result.code, [result.message, ...result.details].join(" "), "check");
      return;
    }
    this.#step("check", "done");
    if (result.version !== undefined) this.#set({ version: result.version });
    if (result.outcome === "waiting-approval") {
      const org = this.place().address;
      this.#state("waiting-approval", {
        approval: {
          added: result.added ?? [],
          url: `${appOrigin("admin", org, String(row.domain))}/`,
        },
      });
      return;
    }
    if (result.outcome === "skipped") {
      this.#fail("SF7009", "An admin declined this version.", "install");
      return;
    }
    this.#live(result.migrated ?? []);
  }

  #live(migrated: string[]): void {
    this.#state("installing");
    this.#step("migrate", migrated.length > 0 ? "done" : "skipped");
    if (migrated.length > 0)
      this.#emit({
        type: "log",
        step: "migrate",
        stream: "stdout",
        line: `migrated ${migrated.join(", ")}`,
      });
    this.#step("install", "done");
    this.#state("live");
  }

  /** A version waiting for an admin: live once they approve, failed once they decline. */
  async #approved(): Promise<void> {
    const row = this.#row();
    if (row === null || row.bundle === null) return;
    const digest = (JSON.parse(String(row.bundle)) as { digest: string }).digest;
    const state = await this.orgHost(this.place().storage).installState(String(row.app));
    if (state?.current?.digest === digest) this.#live([]);
    else if (state?.pending?.release.digest !== digest)
      this.#fail(
        "SF7009",
        "An admin declined this version, or a newer one replaced it.",
        "install",
      );
  }

  /** The events after the `after`-th. */
  events(after = 0, limit = 1000): DeployEvent[] {
    return this.ctx.storage.sql
      .exec(
        "SELECT body FROM deploy_event WHERE seq > ? ORDER BY seq LIMIT ?",
        after,
        Math.min(Math.max(limit, 1), 1000),
      )
      .toArray()
      .map((r) => JSON.parse(String(r.body)) as DeployEvent);
  }

  /** The deploy as C7 gives it. */
  view(): Deploy {
    const row = this.#row();
    if (row === null) throw new Error("There is no such deploy.");
    const parse = <T>(v: unknown): T | undefined =>
      v === null || v === undefined ? undefined : (JSON.parse(String(v)) as T);
    const deploy: Deploy = {
      id: String(row.id),
      organization: String(row.organization),
      app: String(row.app),
      kind: String(row.kind) as Deploy["kind"],
      state: String(row.state) as DeployState,
      distribution: String(row.distribution) as Deploy["distribution"],
      requestedBy: { identity: String(row.identity), via: "workstation" },
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      missing: String(row.state) === "uploading" ? (parse<string[]>(row.missing) ?? []) : [],
      steps: this.#steps(),
      url: String(row.url),
    };
    if (row.version !== null) deploy.version = String(row.version);
    const needs = parse<Deploy["needs"]>(row.needs);
    if (needs !== undefined) deploy.needs = needs;
    const bundle = parse<Deploy["bundle"]>(row.bundle);
    if (bundle !== undefined) deploy.bundle = bundle;
    const error = parse<Deploy["error"]>(row.error);
    if (error !== undefined) deploy.error = error;
    return deploy;
  }
}
