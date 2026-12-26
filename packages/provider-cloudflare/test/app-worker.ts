/**
 * The platform worker of the app tests: the hosts, and a door that runs the bundled app (`APP`,
 * its modules as JSON) through a Worker Loader with the capability of each request. The App
 * Host reaches the same code for its timers and crons.
 */
import { COMPANY_ISSUER, companyService } from "./company-service.ts";
import type { InstallPlace } from "../src/grants.ts";
import type { TrustEnvelope } from "@stackforge/contracts/trust";
import { DurableObject } from "cloudflare:workers";
import type { RecordingHeader } from "@stackforge/contracts/host-api";
import type { FileLimits, MailNews, Outside, PushAnswer } from "@stackforge/host-core";

import { loadedCode, withPlatformModules, type WorkerModules } from "../src/code.ts";
import { bridgeDispatch, dispatch } from "../src/dispatch.ts";
import { frontDoor } from "../src/door.ts";
import {
  AppHostObject as BaseAppHost,
  configFromHeader,
  type AppCode,
  type AppHostConfig,
  type BridgeTarget,
  type CapabilityProps,
  type HostBindings,
} from "../src/hosts.ts";

import type { PlatformMail } from "../src/http.ts";
import type { AccountsObject } from "../src/accounts.ts";
import type { ResolvedPerson } from "../src/org.ts";
import type { PushPost } from "../src/push-queue.ts";

/** The mails the platform sent, for the tests to read (`/__test/mail`). */
const outbox: (PlatformMail & { org: string })[] = [];
/** The bundle digest of each request the front door served (`/__test/served`). */
const served: (string | null)[] = [];
/** The sealed views the installed apps hold, once a test turns them on (`/__test/views`). */
let viewFiles: Record<string, string> | null = null;

export { DatabaseObject, HostCapability } from "../src/hosts.ts";
import { OrgHostObject as BaseOrgHost } from "../src/org.ts";
import type { BackupStore } from "../src/backup.ts";
export { AccountsObject } from "../src/accounts.ts";
import { ControlObject as BaseControl } from "../src/control.ts";

/** The control plane of the tests: the system apps' files in a bucket of the tests. */
import type { HostnameStatus, Hostnames, Lookup } from "../src/own-domains.ts";

export class ControlObject extends BaseControl {
  protected override systemStore(): BackupStore | null {
    const ns = (this.env as unknown as Env).SF_BACKUP_BUCKET;
    return ns === undefined ? null : ns.get(ns.idFromName("system"));
  }

  /** The DNS of the tests, by name and type, and the names their Cloudflare for SaaS serves. */
  #dns: Record<string, string[]> = {};
  #served = new Map<string, HostnameStatus>();

  setDns(lines: Record<string, string[]>): void {
    this.#dns = lines;
  }

  setCertificate(host: string, change: Partial<HostnameStatus>): void {
    const known = this.#served.get(host);
    if (known !== undefined) this.#served.set(host, { ...known, ...change });
  }

  protected override dns(): Lookup {
    return async (name, type) => this.#dns[`${name} ${type}`] ?? [];
  }

  protected override hostnames(): Hostnames | null {
    if (this.env.SF_DOMAINS_ZONE === undefined) return null;
    return {
      ensure: async (host) => {
        const made = {
          id: `ch_${host}`,
          routed: true,
          certificate: "pending",
          errors: [],
        } as const;
        const status: HostnameStatus = this.#served.get(host) ?? { ...made, errors: [] };
        this.#served.set(host, status);
        return status;
      },
      remove: async (id) => void this.#served.delete(id.slice("ch_".length)),
    };
  }

  /** The files deploys and submissions send: the deploys' bucket of the tests. */
  protected override sourceBlobs(): BlobStore | null {
    const ns = (this.env as unknown as Env).SF_BACKUP_BUCKET;
    return ns === undefined ? null : ns.get(ns.idFromName("blobs"));
  }
}
import { ComputeObject as BaseCompute, type Machine } from "../src/computes.ts";
import { BuildObject as BaseBuild } from "../src/builds.ts";
import { containerRunner, type BuildRunner } from "../src/build.ts";
import { localSigner } from "../src/signer.ts";
import { sealRecordedBuild } from "../src/seal.ts";
import type { LogObject } from "../src/log.ts";
export { LogObject } from "../src/log.ts";
// The Seal Worker, reached by the deploys through `SF_SEAL` (a binding to this same worker).
export { default as SealService, RevocationsObject } from "../src/seal-worker.ts";
import { DeployObject as BaseDeploy, type BlobStore, type DeployOrgHost } from "../src/deploys.ts";

interface Env extends HostBindings {
  /** Only where a test takes backups: the bucket, and the secret they are sealed under. */
  SF_BACKUP_BUCKET?: DurableObjectNamespace<BackupBucket>;
  SF_BACKUP_KEY?: string;
  SF_ORG_HOST: DurableObjectNamespace<OrgHostObject>;
  /** Only where a test runs the developer accounts. */
  SF_ACCOUNTS?: DurableObjectNamespace<AccountsObject>;
  /** Only where a test runs the control plane (with `SF_TRUST_ROOT`). */
  SF_CONTROL?: DurableObjectNamespace<ControlObject>;
  /** Only where a test runs builds, and the build key (PKCS #8, base64) its Seal Worker uses. */
  SF_BUILD?: DurableObjectNamespace<BuildObject>;
  SF_TEST_BUILD_KEY?: string;
  /** Only where a test builds for real: the builders of test/builder.ts. */
  SF_TEST_BUILDER?: Fetcher;
  /** Only where a test runs computes: the boxes of test/builder.ts. */
  SF_TEST_BOX?: Fetcher;
  /** The scripts of the test app, by path, as JSON. */
  SF_TEST_SCRIPTS?: string;
  /** Only where a test deploys: the deploys, and where their files are kept. */
  SF_DEPLOY?: DurableObjectNamespace<DeployObject>;
  /** Only where a test keeps the public log of seals (with `SF_LOG_KEY`). */
  SF_LOG?: DurableObjectNamespace<LogObject>;
  APP: string;
  /** The same app after an update: the code of the digest `next`. */
  APP_NEXT?: string;
  LOADER: Parameters<typeof loadedCode>[0];
  /** Only where a test waits for the ticket of a request to end. */
  SF_TICKET_SECONDS?: string;
  /** Only where a test calls the operator API. */
  SF_OPERATOR_TOKEN?: string;
}

const codeOf = (env: Env, digest: string | null = null): AppCode =>
  loadedCode(env.LOADER, digest === "next" ? "app@next" : "app@test", async () => {
    const app = JSON.parse((digest === "next" ? env.APP_NEXT : null) ?? env.APP) as WorkerModules;
    // Behind the platform's own modules, as a kept version runs.
    return withPlatformModules(app.mainModule, app);
  });

/** The files an app declared, which a recording does not say. */
const withFiles = (config: AppHostConfig, files: FileLimits | undefined): AppHostConfig =>
  files === undefined ? config : { ...config, setup: { ...config.setup, files } };

const accountsOf = (ns: Env["SF_ACCOUNTS"]) =>
  ns === undefined ? {} : { accounts: () => ns.get(ns.idFromName("accounts")) };

/** The backup bucket of the tests: an R2 bucket's few calls, on a Durable Object's storage. */
export class BackupBucket extends DurableObject {
  /** The bytes past the first megabyte: a value of a Durable Object holds 2 MiB at most. */
  #rest(key: string): string {
    return `\u0000${key}\u0000`;
  }

  #delay = 0;

  /** Makes each write take this long, as one to a distant bucket does. */
  slowDown(ms: number): void {
    this.#delay = ms;
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    if (this.#delay > 0) await new Promise((resolve) => setTimeout(resolve, this.#delay));
    const mega = 1 << 20;
    await this.delete([key]);
    await this.ctx.storage.put(key, bytes.slice(0, mega));
    for (let i = 1; i * mega < bytes.length; i += 1)
      await this.ctx.storage.put(
        `${this.#rest(key)}${String(i).padStart(6, "0")}`,
        bytes.slice(i * mega, (i + 1) * mega),
      );
  }

  async get(key: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const first = await this.ctx.storage.get<Uint8Array<ArrayBuffer>>(key);
    if (first === undefined) return null;
    const rest = await this.ctx.storage.list<Uint8Array<ArrayBuffer>>({ prefix: this.#rest(key) });
    return new Uint8Array(await new Blob([first, ...rest.values()]).arrayBuffer());
  }

  async list(prefix: string): Promise<string[]> {
    return [...(await this.ctx.storage.list({ prefix })).keys()];
  }

  async delete(keys: string[]): Promise<void> {
    for (const key of keys) {
      const rest = await this.ctx.storage.list({ prefix: this.#rest(key) });
      for (const k of [key, ...rest.keys()]) await this.ctx.storage.delete(k);
    }
  }

  async has(key: string): Promise<boolean> {
    return (await this.ctx.storage.get(key)) !== undefined;
  }
}

export class OrgHostObject extends BaseOrgHost {
  protected override systemStore(): BackupStore | null {
    const ns = (this.env as Env).SF_BACKUP_BUCKET;
    return ns === undefined ? null : ns.get(ns.idFromName("system"));
  }

  /** What the push services were handed, and what they answer to the next ones. */
  #pushed: { url: string; headers: Record<string, string>; body: string }[] = [];
  #services: PushAnswer | null = { sent: true };
  protected override pushPost(): PushPost {
    return async ({ url, headers, body }) => {
      this.#pushed.push({ url, headers, body: b64(body) });
      return this.#services;
    };
  }
  pushed(answer: PushAnswer | null = this.#services) {
    this.#services = answer;
    return this.#pushed.splice(0);
  }
  /** Lets `ms` pass for the pushes that wait, then the alarm rings. */
  async passPushes(ms: number): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE push_queue SET due = due - ?", ms);
    await this.alarm();
  }
  async alarmAt(): Promise<number | null> {
    return this.ctx.storage.getAlarm();
  }

  /** The alarm rings, which nothing calls from outside. */
  night(): Promise<void> {
    return this.alarm();
  }

  protected override async marketplaceCatalog() {
    return [
      {
        app_id: "forgeron.tasks",
        name: "Tasks",
        summary: "Track the work of every team.",
        version: "0.1.0",
        publisher: "forgeron",
        permissions: [
          { permission: "mcp.expose", level: "sensitive", why: "Let Claude file issues." },
        ],
      },
    ];
  }

  /** Installs the canned app as a sealed install would leave it: an address and a live version. */
  protected override async installMarketplaceApp(app: string) {
    this.installApp(app, { profiles: { member: { grants: ["read"], default: true } } });
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_install (app, state) VALUES (?, ?)",
      app,
      JSON.stringify({
        current: { version: "0.1.0", permissions: {} },
        kept: [],
        pending: null,
        applied: [],
        lastSeq: 0,
      }),
    );
    return { ok: true as const, version: "0.1.0" };
  }

  protected override async mailRevoked(org: string, admins: string[], versions: unknown[]) {
    for (const to of admins)
      outbox.push({ org, to, subject: "Revoked", text: JSON.stringify(versions) });
  }

  protected override async latestRevocations(): Promise<unknown> {
    const ns = (this.env as Env).SF_CONTROL;
    return ns === undefined ? null : ns.get(ns.idFromName("control")).revocations();
  }

  protected override async grantsFor(place: InstallPlace): Promise<TrustEnvelope[]> {
    const ns = (this.env as Env).SF_CONTROL;
    return ns === undefined ? [] : ns.get(ns.idFromName("control")).grantsFor(place);
  }

  protected override backupStore(): BackupStore | null {
    const ns = (this.env as Env).SF_BACKUP_BUCKET;
    return ns === undefined ? null : ns.get(ns.idFromName("backups"));
  }

  /** Google, as far as an account goes: each code and each renewal gives the next access. */
  #given = 0;
  #companyService = companyService();
  protected override outside(): Outside {
    return async (request) => {
      const { url, body } = request;
      if (url.startsWith(COMPANY_ISSUER)) return this.#companyService(request);
      const form = new URLSearchParams(new TextDecoder().decode(body ?? new Uint8Array()));
      this.#given += 1;
      const known = url === "https://oauth2.googleapis.com/token" && form.get("client_id") === "g";
      const answer = known
        ? {
            access_token: `a-${this.#given}`,
            refresh_token: `r-${this.#given}`,
            expires_in: 3600,
            scope: "openid https://www.googleapis.com/auth/calendar",
          }
        : { error: "invalid_client" };
      const bytes = new TextEncoder().encode(JSON.stringify(answer));
      return { status: known ? 200 : 401, headers: [], body: bytes };
    };
  }

  /** The token a program gets from the service it runs on. */
  async runForTest(claims: unknown): Promise<string> {
    const body = new TextEncoder().encode(JSON.stringify(claims));
    const url = `${COMPANY_ISSUER}/run`;
    const reply = await this.#companyService({ url, method: "POST", headers: [], body });
    return (JSON.parse(new TextDecoder().decode(reply.body)) as { token: string }).token;
  }

  /** Makes `app` live as a version that declares these connectors. */
  declareForTest(app: string, connectors: unknown[]): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_app_code (app, digest) VALUES (?, ?)",
      app,
      `sha256:${"0".repeat(64)}`,
    );
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_install (app, state) VALUES (?, ?)",
      app,
      JSON.stringify({
        current: { version: "1.0.0", permissions: {}, connectors },
        kept: [],
        pending: null,
        applied: [],
        lastSeq: 0,
      }),
    );
  }

  /**
   * Makes `app` live as a version cleared for `paths` of the Organization's address, as an
   * install of a sealed version with its Clearance would (`system.address`).
   */
  openAtForTest(app: string, paths: string[]): void {
    this.#live(app, { "system.address": { level: "system", targets: paths }, "mcp.expose": {} });
  }

  /** Makes `app` live as a version whose admin approved that it opens `targets` to anyone, `guests` to its guests. */
  openToAnyoneForTest(app: string, targets: string[], guests: string[] = []): void {
    this.#live(app, {
      "public.expose": { level: "sensitive", targets },
      "guests.sign-in": { level: "sensitive", targets: guests },
    });
  }

  /** Makes `app` live as a version whose `events` may leave as webhooks. */
  leavingForTest(app: string, leaving: string[]): void {
    this.#live(app, {}, { leaving });
  }

  /** Makes `app` live as a version that declares these settings and flags. */
  settingsForTest(app: string, settings: object): void {
    this.#live(app, {}, { settings });
  }

  #live(app: string, permissions: Record<string, unknown>, more: object = {}): void {
    const current = { permissions, ...more };
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_app_code (app, digest) VALUES (?, ?)",
      app,
      `sha256:${"0".repeat(64)}`,
    );
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_install (app, state) VALUES (?, ?)",
      app,
      JSON.stringify({ current, kept: [], pending: null, applied: [], lastSeq: 0 }),
    );
  }
}

const controlOf = (ns: Env["SF_CONTROL"]) =>
  ns === undefined ? {} : { control: () => ns.get(ns.idFromName("control")) };

/** The file `name` of a gzipped tar, or `null`. */
async function fromTar(archive: Uint8Array<ArrayBuffer>, name: string) {
  const stream = new Blob([archive]).stream().pipeThrough(new DecompressionStream("gzip"));
  const tar = new Uint8Array(await new Response(stream).arrayBuffer());
  const text = (from: number, to: number) =>
    new TextDecoder().decode(tar.subarray(from, to)).replace(/\0.*$/s, "");
  for (let at = 0; at + 512 <= tar.length;) {
    const path = text(at, at + 100);
    if (path === "") return null;
    const prefix = text(at + 345, at + 500);
    const size = parseInt(text(at + 124, at + 136), 8);
    const full = prefix === "" ? path : `${prefix}/${path}`;
    if (full === name) return tar.slice(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
}

/**
 * The builder's container, on this computer: its server (`builder/main.ts`, run by
 * test/builder.ts), a new one for each build, reached through a service binding.
 */
const localContainer = (builder: Fetcher, build: string) =>
  ({
    start() {},
    getTcpPort: () => ({
      fetch: (url: string, init: RequestInit = {}) =>
        builder.fetch(url, { ...init, headers: { "x-test-build": build } }),
    }),
    destroy: async () => {
      await builder.fetch("http://builder/", {
        method: "DELETE",
        headers: { "x-test-build": build },
      });
    },
  }) as unknown as Container;

/**
 * Where a test has a real builder (`SF_TEST_BUILDER`), a build runs in it, as Forgeron Cloud
 * runs one in its container. Elsewhere, a build without a container: the "source" is the bundle itself, which the stand-in reports
 * on and gives back; a source starting with `FAIL` is a failed build. A gzipped tar (what a
 * deploy sends) builds into its file `bundle.sfb`, or fails without one.
 */
export class BuildObject extends BaseBuild {
  protected override runner(): BuildRunner {
    const builder = (this.env as Env).SF_TEST_BUILDER;
    if (builder !== undefined)
      return containerRunner(localContainer(builder, this.ctx.id.toString()));
    return {
      async run(source, report) {
        report({ event: "builder", step: "unpack", status: "ok" });
        if (source[0] === 0x1f && source[1] === 0x8b) {
          report({ event: "builder", step: "install", status: "ok" });
          const bundle = await fromTar(source, "bundle.sfb");
          if (bundle === null) {
            report({ event: "builder", step: "build", status: "fail", detail: "no bundle.sfb" });
            return null;
          }
          report({ line: "built bundle.sfb" });
          report({ event: "builder", step: "build", status: "ok" });
          return bundle;
        }
        if (new TextDecoder().decode(source.subarray(0, 4)) === "FAIL") {
          report({ event: "builder", step: "build", status: "fail", detail: "type error" });
          return null;
        }
        report({ event: "builder", step: "build", status: "ok" });
        return source;
      },
    };
  }

  protected override store(): BackupStore | null {
    const ns = (this.env as Env).SF_BACKUP_BUCKET;
    return ns === undefined ? null : ns.get(ns.idFromName("builds"));
  }
}

const b64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

/** The deploys of the tests: their files in a bucket of the tests, sealed by the test key. */
export class DeployObject extends BaseDeploy {
  protected override blobs(): BlobStore | null {
    const ns = (this.env as Env).SF_BACKUP_BUCKET;
    return ns === undefined ? null : ns.get(ns.idFromName("blobs"));
  }
}

const deploysOf = (env: Env) => {
  const ns = env.SF_DEPLOY;
  const blobs = env.SF_BACKUP_BUCKET;
  return ns === undefined
    ? {}
    : {
        deploys: {
          deploy: (id: string) => ns.get(ns.idFromName(id)),
          blobs: (): BlobStore | null =>
            blobs === undefined ? null : blobs.get(blobs.idFromName("blobs")),
          orgHost: (org: string) =>
            env.SF_ORG_HOST.get(env.SF_ORG_HOST.idFromName(org)) as unknown as DeployOrgHost,
        },
      };
};

export class ComputeObject extends BaseCompute {
  #up = false;
  protected override machine(): Machine {
    const box = (this.env as Env).SF_TEST_BOX!;
    const headers = { "x-test-build": this.ctx.id.toString() };
    const ask = (path: string, init: RequestInit = {}) =>
      box.fetch(`http://box${path}`, { ...init, headers });
    return {
      start: () => void (this.#up = true),
      running: () => this.#up,
      fetch: ask,
      destroy: async () => {
        this.#up = false;
        await ask("/", { method: "DELETE" });
      },
    };
  }
}

export class AppHostObject extends BaseAppHost {
  protected override async computeScript(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const scripts = JSON.parse((this.env as Env).SF_TEST_SCRIPTS ?? "{}") as Record<string, string>;
    const script = scripts[path];
    return script === undefined ? null : new TextEncoder().encode(script);
  }

  protected override backupStore(): BackupStore | null {
    const ns = (this.env as Env).SF_BACKUP_BUCKET;
    return ns === undefined ? null : ns.get(ns.idFromName("backups"));
  }

  protected override appCode(digest = this.codeDigest()): AppCode {
    return codeOf(this.env as Env, digest);
  }

  /** Who receives webhooks: it keeps them, and answers what the test said. */
  #received: unknown[] = [];
  #answers = 200;
  protected override outside(): Outside {
    return async ({ url, headers, body }) => {
      this.#received.push([url, headers, new TextDecoder().decode(body ?? undefined)]);
      return { status: this.#answers, headers: [], body: new Uint8Array() };
    };
  }
  received(answers = this.#answers): unknown[] {
    this.#answers = answers;
    return this.#received.splice(0);
  }

  protected override async platformMail(org: string, message: PlatformMail): Promise<void> {
    outbox.push({ org, ...message });
  }

  protected override proofMax(): number {
    return 32;
  }

  protected override requestTicketSeconds(): number {
    return Number((this.env as Env).SF_TICKET_SECONDS ?? super.requestTicketSeconds());
  }

  stop(): void {
    this.ctx.abort("stopped by a test");
  }

  protected override async servedHere(host: string): Promise<boolean> {
    const ns = (this.env as Env).SF_CONTROL;
    return ns !== undefined && (await ns.get(ns.idFromName("control")).domainAt(host)) !== null;
  }

  // Every app runs the bundled test app, whatever its digest: a bridge reaches it too.
  protected override runIn(target: BridgeTarget, request: Request): Promise<Response> {
    const exports = (
      this.ctx as unknown as {
        exports: { HostCapability(o: { props: CapabilityProps }): unknown };
      }
    ).exports;
    return bridgeDispatch(
      target,
      request,
      this.env as Env,
      exports,
      codeOf(this.env as Env),
      (work) => this.ctx.waitUntil(work),
    );
  }
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext & { exports: { HostCapability(o: { props: CapabilityProps }): unknown } },
  ): Promise<Response> {
    // The front door, at the address a test names (a browser would send it as Host). The CLI
    // of an end-to-end test calls the account address's API on the worker's own address.
    const own = new URL(request.url);
    const address =
      request.headers.get("x-test-url") ??
      (own.pathname.startsWith("/v1/")
        ? `https://console.forgeron.test${own.pathname}${own.search}`
        : null);
    if (address !== null)
      return frontDoor(new Request(address, request), {
        domain: "forgeron.test",
        orgHost: (org) => env.SF_ORG_HOST.get(env.SF_ORG_HOST.idFromName(org)),
        ...accountsOf(env.SF_ACCOUNTS),
        ...controlOf(env.SF_CONTROL),
        ...deploysOf(env),
        ...(env.SF_OPERATOR_TOKEN === undefined ? {} : { operatorToken: env.SF_OPERATOR_TOKEN }),
        appHost: (name) => env.SF_APP_HOST.get(env.SF_APP_HOST.idFromName(name)),
        // Every version runs the bundled test app; the digest says which one the Org Host chose.
        code: (_org, _app, digest) => {
          served.push(digest);
          return codeOf(env);
        },
        capability: (props) => ctx.exports.HostCapability({ props }),
        later: (work) => ctx.waitUntil(work),
        ...(env.SF_TICKET_SECONDS === undefined
          ? {}
          : { againEvery: Number(env.SF_TICKET_SECONDS) * 500 }),
        assets: {
          index: async () =>
            viewFiles === null
              ? null
              : Object.fromEntries(Object.keys(viewFiles).map((p) => [p, "sha256:00"])),
          file: async (_digest, path) =>
            viewFiles?.[path] === undefined ? null : new TextEncoder().encode(viewFiles[path]),
        },
        mail: async (org, message) => {
          outbox.push({ org, ...message });
        },
      });
    const url = new URL(request.url);
    if (url.pathname.startsWith("/__test/log") && env.SF_LOG !== undefined) {
      // The public log: its read API as anyone sees it, or its RPC methods.
      const log = env.SF_LOG.get(env.SF_LOG.idFromName("builds"));
      if (request.method === "GET")
        return log.fetch(new Request(new URL(url.pathname.slice("/__test/log".length), url)));
      const { method, args } = (await request.json()) as { method: string; args: number[] };
      const target = log as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return Response.json({ result: (await target[method]?.(...args)) ?? null });
    }
    if (url.pathname === "/__test/build" && env.SF_BUILD !== undefined) {
      // The tests drive a build by its RPC methods; bytes travel as base64.
      const build = env.SF_BUILD.get(env.SF_BUILD.idFromName(url.searchParams.get("id") ?? ""));
      const { method, args } = (await request.json()) as { method: string; args: unknown[] };
      if (method === "start") {
        const [id, req, source] = args as [string, never, string];
        return Response.json({
          result: await build.start(
            id,
            req,
            Uint8Array.from(atob(source), (c) => c.charCodeAt(0)),
          ),
        });
      }
      if (method === "files") {
        const files = await build.files();
        return Response.json({
          result:
            files === null
              ? null
              : Object.fromEntries(Object.entries(files).map(([p, bytes]) => [p, b64(bytes)])),
        });
      }
      if (method === "seal") {
        // The Seal Worker: it reads the build by its id and signs what the build recorded.
        const signer = await localSigner("forgeron-release-test", env.SF_TEST_BUILD_KEY ?? "");
        const log = env.SF_LOG?.get(env.SF_LOG.idFromName("builds"));
        return Response.json({ result: await sealRecordedBuild(build, signer, log) });
      }
      const target = build as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return Response.json({ result: (await target[method]?.(...args)) ?? null });
    }
    const hostName = url.searchParams.get("host") ?? "acme/hello";
    const host = env.SF_APP_HOST.get(env.SF_APP_HOST.idFromName(hostName));
    if (url.pathname === "/__test/open") {
      const body = (await request.json()) as RecordingHeader &
        Pick<
          AppHostConfig,
          "crons" | "webhooks" | "mail" | "guests" | "digest" | "address" | "slug"
        > & { declaredComputes?: AppHostConfig["computes"]; files?: FileLimits };
      const {
        declaredComputes: computes,
        files,
        crons,
        webhooks,
        mail,
        guests,
        digest,
        address,
        slug,
      } = body;
      await host.configure({
        ...withFiles(configFromHeader(body), files),
        name: hostName,
        crons,
        webhooks,
        mail,
        ...(guests === undefined ? {} : { guests }),
        ...(computes === undefined ? {} : { computes }),
        ...(address === undefined ? {} : { address }),
        ...(slug === undefined ? {} : { slug }),
        ...(digest === undefined ? {} : { digest }),
      });
      return Response.json({ ok: true });
    }
    if (url.pathname === "/__test/mail-news") {
      const { id, ...news } = (await request.json()) as { id: string } & MailNews;
      await host.mailNews(id, news);
      return Response.json({ ok: true });
    }
    if (url.pathname === "/__test/install") {
      // The control plane hands the Org Host a bundle it fetched by digest (base64 here).
      const { files, update, call } = (await request.json()) as {
        files?: Record<string, string>;
        update?: Record<string, unknown>;
        call?: { method: string; args: unknown[] };
      };
      const org = env.SF_ORG_HOST.get(
        env.SF_ORG_HOST.idFromName(url.searchParams.get("org") ?? "acme"),
      );
      if (call) {
        const target = org as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
        return Response.json((await target[call.method]?.(...call.args)) ?? null);
      }
      const bytes = Object.fromEntries(
        Object.entries(files ?? {}).map(([path, b64]) => [
          path,
          Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
        ]),
      );
      return Response.json(await org.install(bytes, update ?? {}));
    }
    if (url.pathname === "/__test/control" && env.SF_CONTROL !== undefined) {
      // One call of the control plane, as the platform worker makes it.
      const { method, args } = (await request.json()) as { method: string; args: unknown[] };
      const control = env.SF_CONTROL.get(env.SF_CONTROL.idFromName("control"));
      const target = control as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return Response.json((await target[method]?.(...args)) ?? null);
    }
    if (url.pathname === "/__test/served") return Response.json(served.splice(0));
    if (url.pathname === "/__test/mail") return Response.json(outbox.splice(0));
    // The App Host stops as when its machine does: what it had in hand is lost.
    if (url.pathname === "/__test/stop") {
      const stopping = (host as unknown as { stop(): Promise<void> }).stop();
      return Response.json(await stopping.catch(() => null));
    }
    if (url.pathname === "/__test/wake") return Response.json(await host.wake());
    const org = env.SF_ORG_HOST.get(
      env.SF_ORG_HOST.idFromName(url.searchParams.get("org") ?? "acme"),
    );
    if (url.pathname === "/__test/views") {
      viewFiles =
        request.method === "DELETE" ? null : ((await request.json()) as Record<string, string>);
      return Response.json({ ok: true });
    }
    if (url.pathname === "/__test/org") {
      // The tests drive the Org Host by its RPC methods.
      const { method, args } = (await request.json()) as { method: string; args: unknown[] };
      const target = org as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return Response.json({ result: (await target[method]?.(...args)) ?? null });
    }
    // Without an Organization, the tests' own person.
    let person: ResolvedPerson = {
      kind: "user",
      id: "per_01JF0000000000000000000ADA",
      session: "ses_01JF0000000000000000000ADA",
      levels: ["read", "write"],
      assurance: { method: "passkey", at: Math.floor(Date.now() / 1000) },
    };
    if (url.searchParams.has("org")) {
      // Behind an Organization: who asks comes from the session cookie, nowhere else.
      const token = /(?:^|;\s*)sf_session=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
      const resolved = token === undefined ? null : await org.resolve(token, "local.hello");
      if (!resolved?.ok)
        return Response.json(
          {
            ok: false,
            error: { code: "UNAUTHENTICATED", reason: resolved?.reason ?? "no_session" },
          },
          { status: 401 },
        );
      person = resolved.person;
    }
    if (url.pathname === "/__test/app-host") {
      const { method, args } = (await request.json()) as { method: string; args: unknown[] };
      const target = host as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      const result = await target[method]?.(...args);
      // A streamed answer is read whole: its lines, as text.
      if (result instanceof ReadableStream)
        return Response.json({ result: await new Response(result).text() });
      return Response.json({ result: result ?? null });
    }
    if (url.pathname === "/__test/bucket") {
      // The bytes the bucket holds for a key, base64: what a reader of the bucket would see.
      const ns = env.SF_BACKUP_BUCKET;
      const bucket = ns?.get(ns.idFromName("backups"));
      const slow = url.searchParams.get("slow");
      if (slow !== null) await bucket?.slowDown(Number(slow));
      const prefix = url.searchParams.get("list");
      if (prefix !== null)
        return Response.json(
          ((await bucket?.list(prefix)) ?? []).filter((key) => !key.startsWith("\u0000")),
        );
      if (request.method === "DELETE") await bucket?.delete([url.searchParams.get("key") ?? ""]);
      if (request.method === "PUT")
        await bucket?.put(
          url.searchParams.get("key") ?? "",
          Uint8Array.from(atob(await request.text()), (c) => c.charCodeAt(0)),
        );
      const bytes = await bucket?.get(url.searchParams.get("key") ?? "");
      return Response.json(bytes ? btoa(String.fromCharCode(...bytes)) : null);
    }
    if (url.pathname === "/__test/audit") return Response.json(await host.audit());
    const started = performance.now();
    const response = await dispatch({
      request,
      host,
      hostName,
      address: url.searchParams.get("address") ?? "moreau",
      capability: (props) => ctx.exports.HostCapability({ props }),
      later: (work) => ctx.waitUntil(work),
      code: codeOf(env),
      person,
    });
    const headers = new Headers(response.headers);
    headers.set("x-sf-ms", (performance.now() - started).toFixed(1));
    return new Response(response.body, { status: response.status, headers });
  },
};
