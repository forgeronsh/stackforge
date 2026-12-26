/**
 * Forgeron Cloud's control plane (P2-18): the list of Organizations, who owns each, and the
 * steps that create and delete one. Creating an Organization sets up its Org Host (its handle,
 * what it trusts, its nightly backup) and invites its first admin; its addresses answer at once.
 * Deleting one erases its Org Host, apps, data and backups, and its addresses answer 404.
 *
 * One object for the whole platform in phase 2; the list moves to a database when it grows.
 */
import { baseUpdate } from "./base-update.ts";
import { regionStub } from "./jurisdiction.ts";
import { DEFAULT_REGION, REGIONS, parseRegion, type Region } from "./region.ts";
import { DurableObject } from "cloudflare:workers";
import type { SignatureEntry } from "@stackforge/contracts/bundle";
import type { Revocations, StopOrder, TrustEnvelope, TrustRoot } from "@stackforge/contracts/trust";

import { fromBase64, toBase64, ulid } from "@stackforge/host-core";
import type { HistoryEntry, InstallState } from "@stackforge/host-core/install";
import { identityAuthority, type AccountBindings } from "./accounts.ts";
import type { Owned } from "./attestations.ts";
import {
  LABEL_MAX,
  MAIN_INSTANCE,
  NAME,
  instanceOf,
  mainPlace,
  readPlace,
  type Place,
} from "./address.ts";
import { mailCode } from "./mail-address.ts";
import { r2BackupStore, type BackupStore } from "./backup.ts";
import type { BuildObject } from "./builds.ts";
import type { StoredIcon } from "./icon.ts";
import { systemKey, type OrgBindings, type OrgHostObject } from "./org.ts";
import type {
  NewRevocation,
  NewStop,
  RevocationRefusal,
  SignedRevocations,
} from "./revocations.ts";
import type SealService from "./seal-worker.ts";
import { addSeal } from "./seal.ts";
import { blobKey, r2BlobStore, type BlobStore } from "./deploys.ts";
import { tryCompute } from "./compute-smoke.ts";
import { tryDocument } from "./documents.ts";
import type { Loader } from "./loader.ts";
import { tryFiles } from "./files.ts";
import {
  DECISIONS,
  DeveloperStore,
  WITHDRAWN,
  isDecisionCode,
  maySubmit,
  publisherName,
  VISIBILITIES,
  asksNothingNew,
  type About,
  type Countersigned,
  type Developer,
  type DeveloperSeal,
  type Listing,
  type PartnerRequest,
  type ProfileApp,
  type Release,
  type ServiceKey,
  type SourceFile,
  type Submission,
  type Visibility,
  isOrganizationPublisher,
  answersFor,
  organizationPublisher,
} from "./developer.ts";
import {
  GrantStore,
  type AdvanceClearance,
  type GrantRefusal,
  type InstallPlace,
  type KeptClearance,
  type NewClearance,
} from "./grants.ts";
import { gzipTar } from "./tar.ts";
import { domainsOf } from "./hosts.ts";
import {
  OwnDomains,
  cloudflareHostnames,
  publicDns,
  type DomainView,
  type Hostnames,
  type Lookup,
  type ServedDomain,
} from "./own-domains.ts";

/** The codes a refused seal of a bundle built elsewhere answers with. */
const SEAL_CODES: Record<string, string> = {
  bad_bundle: "SF7013",
  analysis_errors: "SF7014",
  analysis_other_bundle: "SF7014",
  needs_clearance: "SF6032",
  not_configured: "SF7012",
};

/** The bindings of the control plane. */
export interface ControlBindings extends OrgBindings, Partial<AccountBindings> {
  SF_ORG_HOST: DurableObjectNamespace<OrgHostObject>;
  /** The trust root every new Organization starts from (`stackforge.trust-root/1`, JSON). */
  SF_TRUST_ROOT: string;
  /**
   * Forgeron's public authorities added since SF_TRUST_ROOT was made (the build seal's
   * release-ca, the review key of Clearances), a JSON array: they join every new Organization's
   * root, and `reconcile` adds them to the older ones. Public keys only, so a plain variable.
   */
  SF_AUTHORITIES?: string;
  /** The Organization whose owner reviews Marketplace submissions (default `forgeronsh`). */
  SF_REVIEW_ORG?: string;
  /** The Builds service and the Seal Worker, which build and seal the system apps. */
  SF_BUILD?: DurableObjectNamespace<BuildObject>;
  SF_SEAL?: Service<SealService>;
  /** Where the system apps' sealed files are kept, and the files deploys send. */
  SF_BLOB_BUCKET?: R2Bucket;
  SF_LOADER?: Loader;
  /** The platform's domains, as the hosts have them (`domainsOf`). */
  SF_DOMAIN?: string;
  SF_CONSOLE_DOMAIN?: string;
  SF_FORMER_DOMAINS?: string;
  /**
   * The Organizations' own domains: the id of SF_DOMAIN's zone, with Cloudflare for SaaS on, and
   * a token (a secret) that may edit its certificates and nothing else. Absent, none is taken.
   */
  SF_DOMAINS_ZONE?: string;
  SF_DOMAINS_TOKEN?: string;
}

/**
 * Forgeron's system apps: every Organization has them, installed when it is created and updated
 * by `reconcile`, like the apps a phone comes with. Built from source by the Builds service and
 * sealed by the Seal Worker like any app, released by the operator (`/v1/operator/`).
 */
const SYSTEM_APPS = ["forgeron.hub", "forgeron.admin"] as const;

/**
 * Forgeron's base apps: sealed once per version like the system apps and kept the same way, but
 * an Organization installs them (offered, ticked, when it is created, or from its Marketplace)
 * and an admin can remove them. `reconcile` keeps an installed one up to date. `ESSENTIALS` are the ones offered ticked at creation.
 */
const BASE_APPS = [
  "forgeron.tasks",
  "forgeron.knowledge",
  "forgeron.people",
  "forgeron.requests",
  "forgeron.crm",
  "forgeron.helpdesk",
] as const;
const ESSENTIALS: readonly string[] = [
  "forgeron.tasks",
  "forgeron.knowledge",
  "forgeron.people",
  "forgeron.requests",
];

/** What the Marketplace shows of a base app, read from its sealed manifest at release. */

/** Where a system release stands. */
export interface SystemRelease {
  build: string;
  app: string;
  state: "building" | "released" | "failed";
  digest: string | null;
  version: string | null;
  error: string | null;
}

/** What `reconcile` did in each Organization. */
export interface Reconciled {
  handle: string;
  trusted: string[];
  apps: { app: string; outcome: string; message?: string }[];
}

type BuildStub = {
  start: (...a: Parameters<BuildObject["start"]>) => ReturnType<BuildObject["start"]>;
  status: () => Promise<ReturnType<BuildObject["status"]>>;
  events: (after?: number, limit?: number) => Promise<ReturnType<BuildObject["events"]>>;
  files: () => ReturnType<BuildObject["files"]>;
  record: () => Promise<ReturnType<BuildObject["record"]>>;
};

/** How long a developer has to seal what Forgeron built (their certificate counts that long). */
const SEAL_MS = 55 * 60 * 1000;
/** When the revocation list is read and sent again, and when after an Organization missed it. */
const REFRESH_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;
/** When the daily work is due, in the storage: the same alarm rings for the domains. */
const DAILY = "daily_due";
const SOONEST_MS = 30 * 1000;

/** Reads what the Marketplace shows from the sealed manifest. */
function aboutOf(files: Record<string, Uint8Array<ArrayBuffer>>): About {
  try {
    const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"])) as {
      app?: { name?: string; summary?: string };
      permissions?: Record<string, { level?: string; why?: string }>;
    };
    return {
      name: manifest.app?.name ?? "",
      summary: manifest.app?.summary ?? "",
      permissions: Object.entries(manifest.permissions ?? {}).map(([permission, p]) => ({
        permission,
        level: p.level ?? null,
        why: p.why ?? null,
      })),
    };
  } catch {
    return { name: "", summary: "", permissions: [] };
  }
}

/**
 * Handles that would read as the platform's own addresses, or pass for it: never an
 * Organization's.
 */
export const RESERVED_HANDLES = new Set([
  "account",
  "accounts",
  "admin",
  "api",
  "app",
  "apps",
  "cloud",
  "console",
  "docs",
  // The names of the Organizations' own domains point under it.
  "domains",
  "help",
  "font",
  "hub",
  "icons",
  // The owner of an app before its person signs in (`stackforge create --owner me`).
  "local",
  "login",
  "mail",
  "mcp",
  "sign-in",
  "stackforge",
  "status",
  "support",
  "ui",
  "www",
  // `xn--` starts an encoded international name: no instance of it could have an address.
  "xn",
]);

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

export interface Organization {
  handle: string;
  name: string;
  owner: string;
  created: number;
  /** Where its servers are, chosen when it was created. */
  region: Region;
  /** Whether it has set an icon of its own. */
  icon: boolean;
  /** Whether its owner hid the "Finish setting up" card of the console. */
  setupHidden: boolean;
}

export type CreateRefusal =
  | "invalid_handle"
  | "reserved_handle"
  | "handle_taken"
  | "invalid_name"
  | "invalid_email"
  | "region_unavailable";

/** What creating an Organization gives: the first admin's invitation, for the mail. */
export interface Created {
  ok: true;
  organization: Organization;
  invitation: { email: string; token: string; expires: number };
}

/** One instance of an Organization, as its developers see it. */
export interface InstanceView {
  /** `main`, or the part of its address after the two hyphens: `lyon`. */
  name: string;
  /** Its name as people read it. */
  title: string;
  /** Its label in addresses: `moreau`, or `moreau--lyon`. */
  address: string;
}

/** The longest address of a system app, which every instance gets: `admin-<instance>`. */
const ADMIN_PREFIX = "admin-".length;

export class ControlObject extends DurableObject<ControlBindings> {
  constructor(ctx: DurableObjectState, env: ControlBindings) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS organization (handle TEXT PRIMARY KEY,
      name TEXT NOT NULL, owner TEXT NOT NULL, created INTEGER NOT NULL,
      deleting INTEGER NOT NULL DEFAULT 0)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS system_release (build TEXT PRIMARY KEY,
      app TEXT NOT NULL, state TEXT NOT NULL, clearances TEXT NOT NULL, digest TEXT,
      version TEXT, error TEXT, created TEXT NOT NULL)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS system_app (app TEXT PRIMARY KEY,
      digest TEXT NOT NULL, version TEXT NOT NULL, paths TEXT NOT NULL, clearances TEXT NOT NULL,
      released TEXT NOT NULL)`);
    // The icon an Organization sets for itself: its avatar, and its favicon.
    for (const column of [
      "ALTER TABLE organization ADD COLUMN icon BLOB",
      "ALTER TABLE organization ADD COLUMN icon_type TEXT",
      // Set once its owner hides the setup card of the console, or skips the whole setup.
      "ALTER TABLE organization ADD COLUMN setup_hidden INTEGER NOT NULL DEFAULT 0",
      // Where its servers are; every Organization made before the choice is in Europe.
      "ALTER TABLE organization ADD COLUMN region TEXT NOT NULL DEFAULT 'eu'",
    ]) {
      try {
        ctx.storage.sql.exec(column);
      } catch {
        // the column is there already
      }
    }
    // The instances an Organization opened beside its main one, which has no row: it is the
    // Organization's own. `storage` is what its objects, keys and backups are named by.
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS instance (address TEXT PRIMARY KEY,
      organization TEXT NOT NULL, name TEXT NOT NULL, storage TEXT NOT NULL UNIQUE,
      created INTEGER NOT NULL, deleting INTEGER NOT NULL DEFAULT 0)`);
    // The labels too long for the address of a mail, by what stands for them there.
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS mail_label (code TEXT PRIMARY KEY, label TEXT NOT NULL)",
    );
    OwnDomains.create(ctx.storage.sql);
    // Forgeron's revocation list as last read from the Seal Worker, and which one each
    // Organization holds.
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS revocation_list (one INTEGER PRIMARY KEY
      CHECK (one = 1), sequence INTEGER NOT NULL, envelope TEXT NOT NULL)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS revocation_sent (handle TEXT PRIMARY KEY,
      sequence INTEGER NOT NULL)`);
    // A base app is released like a system app but installed on request (kind 'base').
    for (const column of [
      "ALTER TABLE system_app ADD COLUMN kind TEXT NOT NULL DEFAULT 'system'",
      "ALTER TABLE system_app ADD COLUMN about TEXT NOT NULL DEFAULT '{}'",
    ]) {
      try {
        ctx.storage.sql.exec(column);
      } catch {
        // the column is there already
      }
    }
  }

  /** Forgeron's authorities added since the trust root was made (SF_AUTHORITIES). */
  #extraAuthorities(): TrustRoot["authorities"] {
    if (this.env.SF_AUTHORITIES === undefined || this.env.SF_AUTHORITIES.trim() === "") return [];
    return JSON.parse(this.env.SF_AUTHORITIES) as TrustRoot["authorities"];
  }

  /**
   * Every authority of Forgeron an Organization must know today: those of SF_AUTHORITIES, and
   * the identity-ca the accounts sign with, which vouches for each developer's seal.
   */
  async #forgeronAuthorities(): Promise<TrustRoot["authorities"]> {
    const { SF_IDENTITY_CA_ID, SF_IDENTITY_CA_KEY } = this.env;
    const extra = this.#extraAuthorities();
    if (SF_IDENTITY_CA_ID === undefined || SF_IDENTITY_CA_KEY === undefined) return extra;
    return [...extra, await identityAuthority({ SF_IDENTITY_CA_ID, SF_IDENTITY_CA_KEY })];
  }

  /** The trust root a new Organization starts from: SF_TRUST_ROOT and the authorities since. */
  async trustRoot(): Promise<TrustRoot> {
    const root = JSON.parse(this.env.SF_TRUST_ROOT) as TrustRoot;
    const kept = new Map(root.authorities.map((a) => [a.id, a]));
    for (const a of await this.#forgeronAuthorities()) {
      const held = kept.get(a.id);
      if (held === undefined || (a.role === "identity-ca" && held.key.spki !== a.key.spki))
        kept.set(a.id, a);
    }
    return { ...root, authorities: [...kept.values()] };
  }

  /**
   * Before a version reaches `handle`: its trust root has Forgeron's authorities of today and it
   * holds the latest revocation list. Never a reason to stop: a server checks with what it has.
   */
  async prepareTrust(handle: string): Promise<string[]> {
    const trusted = await this.#org(handle).trustForgeronAuthorities(
      await this.#forgeronAuthorities(),
    );
    await this.#sendRevocations(handle);
    return trusted;
  }

  // --- revocations (C9) ---

  #revocationList(): SignedRevocations | null {
    const row = this.ctx.storage.sql
      .exec("SELECT sequence, envelope FROM revocation_list")
      .toArray()[0];
    return row === undefined
      ? null
      : {
          sequence: Number(row.sequence),
          envelope: JSON.parse(String(row.envelope)) as TrustEnvelope,
        };
  }

  #keepRevocations({ sequence, envelope }: SignedRevocations): void {
    if (sequence <= (this.#revocationList()?.sequence ?? 0)) return;
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO revocation_list (one, sequence, envelope) VALUES (1, ?, ?)",
      sequence,
      JSON.stringify(envelope),
    );
  }

  /** The signed list for anyone to read; `null` while Forgeron has no revocation key. */
  revocations(): TrustEnvelope | null {
    return this.#revocationList()?.envelope ?? null;
  }

  /** The bundles taken back or stopped, by digest. */
  #revokedBundles(): Set<string> {
    const envelope = this.revocations();
    if (envelope === null) return new Set();
    const read = <T>(signed: TrustEnvelope) =>
      JSON.parse(new TextDecoder().decode(fromBase64(signed.payload))) as T;
    const { entries, stops = [] } = read<Revocations>(envelope);
    const orders = stops.filter((s) => s.lift === undefined).map((s) => read<StopOrder>(s.order));
    return new Set([
      ...entries.filter((e) => e.kind === "bundle").map((e) => e.subject),
      ...orders.flatMap((o) => o.versions.map((v) => v.digest)),
    ]);
  }

  /** Reads the list again from the Seal Worker, which signs it anew each day. */
  async #refreshRevocations(): Promise<void> {
    const seal = this.env.SF_SEAL;
    if (seal === undefined) return;
    try {
      const list = await seal.revocations();
      if (list !== null) this.#keepRevocations(list);
    } catch (error) {
      // A Seal Worker from before revocations has no such method.
      console.error(JSON.stringify({ revocations: "not read", error: String(error) }));
    }
  }

  /** Gives `handle` the list it lacks. Whether it holds the latest one now. */
  async #sendRevocations(handle: string): Promise<boolean> {
    const list = this.#revocationList();
    if (list === null) return true;
    const sent = this.ctx.storage.sql
      .exec("SELECT sequence FROM revocation_sent WHERE handle = ?", handle)
      .toArray()[0];
    if (Number(sent?.sequence ?? 0) >= list.sequence) return true;
    try {
      const received = await this.#org(handle).receiveRevocations(list.envelope);
      if (!received.ok) throw new Error(`${received.code}: ${received.message}`);
    } catch (error) {
      console.error(JSON.stringify({ revocations: "not sent", handle, error: String(error) }));
      return false;
    }
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO revocation_sent (handle, sequence) VALUES (?, ?)",
      handle,
      list.sequence,
    );
    return true;
  }

  /** Gives every Organization the list; the alarm tries the ones that failed again. */
  async #spreadRevocations(): Promise<{ sent: number; waiting: string[] }> {
    if (this.#revocationList() === null) return { sent: 0, waiting: [] };
    const authorities = await this.#forgeronAuthorities();
    const waiting: string[] = [];
    let sent = 0;
    for (const handle of this.#handles()) {
      try {
        // The key that signed the list may be newer than the Organization's root.
        await this.#org(handle).trustForgeronAuthorities(authorities);
      } catch {
        waiting.push(handle);
        continue;
      }
      if (await this.#sendRevocations(handle)) sent += 1;
      else waiting.push(handle);
    }
    await this.#ring(Date.now() + (waiting.length > 0 ? RETRY_MS : REFRESH_MS));
    return { sent, waiting };
  }

  /**
   * Sets the alarm at what comes first: the daily work, at `daily` from now on, or the next look
   * at the Organizations' own domains.
   */
  async #ring(daily?: number): Promise<void> {
    const { storage } = this.ctx;
    // An alarm set before the two were told apart is the daily work's.
    const due =
      daily ?? (await storage.get<number>(DAILY)) ?? (await storage.getAlarm()) ?? undefined;
    if (due !== undefined) await storage.put(DAILY, due);
    const domains = this.#domains().next();
    const times = [due, domains].filter((t) => t !== undefined && t !== null);
    // Never at once: a look that fails must not ring without end.
    if (times.length > 0)
      await storage.setAlarm(Math.max(Math.min(...times), Date.now() + SOONEST_MS));
  }

  override async alarm(): Promise<void> {
    await this.#domains().watch();
    // An alarm of a version that kept no time for the daily work is that work's.
    const due = (await this.ctx.storage.get<number>(DAILY)) ?? 0;
    if (due <= Date.now()) {
      // Set first: work that fails is tried again in an hour.
      await this.ctx.storage.put(DAILY, Date.now() + RETRY_MS);
      await this.#daily();
      // Without a list, nothing said when the next one is.
      if (this.#revocationList() === null)
        await this.ctx.storage.put(DAILY, Date.now() + REFRESH_MS);
    }
    await this.#ring();
  }

  /** Once a day (an hour after a failure): the list signed again, to every Organization. */
  async #daily(): Promise<void> {
    await this.#refreshRevocations();
    await this.#spreadRevocations();
    // The approvals of Partners about to end are signed again.
    for (const { app } of this.#developers().listings()) await this.#approveListed(app);
  }

  /**
   * Forgeron takes something back (a bundle, a device, a certificate, a key, a Clearance): the
   * Seal Worker signs the new list and every Organization gets it now. What it takes down no
   * longer installs, nor comes back; a live version keeps serving, flagged with the reason.
   */
  async revoke(
    entry: NewRevocation,
  ): Promise<
    | { ok: true; sequence: number; sent: number; waiting: string[] }
    | { ok: false; reason: RevocationRefusal }
  > {
    const seal = this.env.SF_SEAL;
    if (seal === undefined) return { ok: false, reason: "not_configured" };
    const done = await seal.revoke(entry);
    if (!done.ok) return done;
    this.#keepRevocations(done);
    return { ok: true, sequence: done.sequence, ...(await this.#spreadRevocations()) };
  }

  /**
   * Pauses dangerous versions of an app everywhere they run (C9, stop order). Nothing is signed
   * before the operator gave back, as `confirm`, how many servers run them: the first call tells.
   */
  async stop(
    order: NewStop,
    confirm: number | null,
  ): Promise<
    | { ok: true; signed: false; running: string[] }
    | { ok: true; signed: true; order: string; sent: number; waiting: string[] }
    | { ok: false; reason: RevocationRefusal | "count_changed"; running?: string[] }
  > {
    const seal = this.env.SF_SEAL;
    if (seal === undefined) return { ok: false, reason: "not_configured" };
    const digests = order.versions.map((v) => v.digest);
    const running: string[] = [];
    for (const handle of this.#handles())
      if (await this.#org(handle).runsOneOf(order.app, digests)) running.push(handle);
    if (confirm === null) return { ok: true, signed: false, running };
    if (confirm !== running.length) return { ok: false, reason: "count_changed", running };
    const done = await seal.stop(order);
    if (!done.ok) return done;
    this.#keepRevocations(done);
    return { ok: true, signed: true, order: done.order.id, ...(await this.#spreadRevocations()) };
  }

  /** Ends a stop order everywhere. */
  async liftStop(
    order: string,
    message?: string,
  ): Promise<
    | { ok: true; sequence: number; sent: number; waiting: string[] }
    | { ok: false; reason: RevocationRefusal }
  > {
    const seal = this.env.SF_SEAL;
    if (seal === undefined) return { ok: false, reason: "not_configured" };
    const done = await seal.lift(order, message);
    if (!done.ok) return done;
    this.#keepRevocations(done);
    return { ok: true, sequence: done.sequence, ...(await this.#spreadRevocations()) };
  }

  // --- system apps ---

  #build(name: string): BuildStub {
    const ns = this.env.SF_BUILD;
    if (ns === undefined) throw new Error("No Builds service is bound (SF_BUILD).");
    return ns.get(ns.idFromName(name)) as unknown as BuildStub;
  }

  /** Where the system apps' sealed files are kept; the tests give their own. */
  protected systemStore(): BackupStore | null {
    return this.env.SF_BLOB_BUCKET === undefined ? null : r2BackupStore(this.env.SF_BLOB_BUCKET);
  }

  #blobs(): BackupStore {
    const store = this.systemStore();
    if (store === null) throw new Error("No bucket keeps the system apps (SF_BLOB_BUCKET).");
    return store;
  }

  /**
   * Starts a release of the system app `app` from `source` (a gzipped tar of its project, its
   * dependencies' lockfile in it): the Builds service builds it, `systemRelease` follows it.
   * `clearances` go with it to every install (Administration's `system.*` permissions).
   */
  async releaseSystemApp(
    app: string,
    source: Uint8Array<ArrayBuffer>,
    clearances: TrustEnvelope[] = [],
  ): Promise<{ ok: true; build: string } | { ok: false; reason: string }> {
    if (![...SYSTEM_APPS, ...BASE_APPS].includes(app as never))
      return { ok: false, reason: `${app} is not a system app nor a base app` };
    const build = `system-${app.replace(".", "-")}-${Date.now().toString(36)}`;
    const started = await this.#build(build).start(
      build,
      {
        app,
        owner: { kind: "organization", handle: "forgeron" },
        distribution: "internal",
        requestedBy: "forgeron-operator",
      },
      source,
    );
    if (!started.ok)
      return {
        ok: false,
        reason: `${started.reason}${started.detail ? ` (${started.detail})` : ""}`,
      };
    this.ctx.storage.sql.exec(
      `INSERT INTO system_release (build, app, state, clearances, created) VALUES (?, ?, 'building', ?, ?)`,
      build,
      app,
      JSON.stringify(clearances),
      new Date().toISOString(),
    );
    return { ok: true, build };
  }

  #release(build: string): SystemRelease | null {
    const row = this.ctx.storage.sql
      .exec(
        "SELECT build, app, state, digest, version, error FROM system_release WHERE build = ?",
        build,
      )
      .toArray()[0];
    if (row === undefined) return null;
    return {
      build: String(row.build),
      app: String(row.app),
      state: row.state as SystemRelease["state"],
      digest: row.digest === null ? null : String(row.digest),
      version: row.version === null ? null : String(row.version),
      error: row.error === null ? null : String(row.error),
    };
  }

  /**
   * Where the release `build` stands, moving it on: once built, the Seal Worker seals it, its
   * files are kept, it becomes the system app's version, and every Organization gets it.
   * `events` are the builder's lines after `after`, for the operator's terminal.
   */
  async systemRelease(
    build: string,
    after = 0,
  ): Promise<{
    release: SystemRelease | null;
    events: { seq: number; at: string; event: unknown }[];
  }> {
    const release = this.#release(build);
    if (release === null) return { release: null, events: [] };
    const stub = this.#build(build);
    const events = (await stub.events(after, 500)).map(({ seq, at, event }) => ({
      seq,
      at,
      event,
    }));
    if (release.state !== "building") return { release, events };
    const status = await stub.status();
    const fail = (error: string) => {
      this.ctx.storage.sql.exec(
        "UPDATE system_release SET state = 'failed', error = ? WHERE build = ?",
        error,
        build,
      );
      return { release: this.#release(build), events };
    };
    if (status === null) return fail("the build is gone");
    if (status.state === "queued" || status.state === "running") return { release, events };
    if (status.state === "failed")
      return fail(
        `the build failed (${status.failure?.reason ?? "unknown"})${status.failure?.detail ? `: ${status.failure.detail}` : ""}`,
      );
    if (status.state === "built") {
      const seal = this.env.SF_SEAL;
      if (seal === undefined) return fail("no Seal Worker is bound (SF_SEAL)");
      // The system apps are Official: sealed with the official key once the Seal Worker holds
      // it, and as before (the build seal) until then.
      let sealed = await seal.sealOfficial(build);
      if (!sealed.ok && sealed.reason === "not_configured") sealed = await seal.seal(build);
      if (!sealed.ok) return fail(`the Seal Worker did not seal it: ${sealed.reason}`);
    }
    const files = await stub.files();
    if (files === null) return fail("the sealed build has no files");
    const digest = String((await stub.status())?.digest ?? "");
    let version = "";
    try {
      const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"])) as {
        app?: { version?: string };
      };
      version = String(manifest.app?.version ?? "");
    } catch {
      return fail("the bundle has no readable manifest.json");
    }
    const bucket = this.#blobs();
    for (const [path, bytes] of Object.entries(files))
      await bucket.put(systemKey(digest, path), bytes);
    const clearances = String(
      this.ctx.storage.sql
        .exec("SELECT clearances FROM system_release WHERE build = ?", build)
        .one().clearances,
    );
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO system_app (app, digest, version, paths, clearances, released, kind, about)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      release.app,
      digest,
      version,
      JSON.stringify(Object.keys(files)),
      clearances,
      new Date().toISOString(),
      (BASE_APPS as readonly string[]).includes(release.app) ? "base" : "system",
      JSON.stringify(aboutOf(files)),
    );
    this.ctx.storage.sql.exec(
      "UPDATE system_release SET state = 'released', digest = ?, version = ? WHERE build = ?",
      digest,
      version,
      build,
    );
    // Installs a system app everywhere, and updates a base app where it is installed.
    await this.reconcile();
    return { release: this.#release(build), events };
  }

  /** The system apps as released: id, digest, version. */
  systemApps(): { app: string; digest: string; version: string }[] {
    return this.ctx.storage.sql
      .exec("SELECT app, digest, version FROM system_app ORDER BY app")
      .toArray()
      .map((r) => ({ app: String(r.app), digest: String(r.digest), version: String(r.version) }));
  }

  /** The base apps as released, for the Marketplace: what each is and asks for. */
  marketplace(): (About & { app_id: string; version: string; essential: boolean })[] {
    return this.ctx.storage.sql
      .exec("SELECT app, version, about FROM system_app WHERE kind = 'base' ORDER BY app")
      .toArray()
      .map((r) => ({
        app_id: String(r.app),
        version: String(r.version),
        essential: ESSENTIALS.includes(String(r.app)),
        ...(JSON.parse(String(r.about)) as About),
      }));
  }

  /** Installs a released base app in an Organization, as its admin asks. */
  async installBaseApp(
    handle: string,
    app: string,
  ): Promise<{ ok: true; version: string } | { ok: false; message: string }> {
    const row = this.ctx.storage.sql
      .exec(
        "SELECT digest, version, paths, clearances FROM system_app WHERE app = ? AND kind = 'base'",
        app,
      )
      .toArray()[0];
    if (row === undefined) return { ok: false, message: `${app} is not released yet.` };
    const clearances = JSON.parse(String(row.clearances)) as TrustEnvelope[];
    await this.prepareTrust(handle);
    const result = await this.#org(handle).installStored(
      String(row.digest),
      JSON.parse(String(row.paths)) as string[],
      {
        approval: "forgeron",
        ...(clearances.length > 0 ? { clearances } : {}),
      },
    );
    return result.ok
      ? { ok: true, version: String(row.version) }
      : { ok: false, message: `${result.code}: ${result.message}` };
  }

  // --- the Developer Program ---

  #developerStore: DeveloperStore | undefined;

  #developers(): DeveloperStore {
    this.#developerStore ??= new DeveloperStore(this.ctx.storage.sql);
    return this.#developerStore;
  }

  /** Where the files deploys and submissions send are kept; the tests give their own. */
  protected sourceBlobs(): BlobStore | null {
    return this.env.SF_BLOB_BUCKET === undefined ? null : r2BlobStore(this.env.SF_BLOB_BUCKET);
  }

  /** The account's place in the Developer Program, `null` before it joins. */
  developerOf(account: string): Developer | null {
    return this.#developers().developer(account);
  }

  /** Joins the Developer Program under the publisher's name `name` (or renames it). */
  joinDeveloperProgram(
    account: string,
    handle: string,
    name: string,
  ): { ok: true; developer: Developer } | { ok: false; message: string } {
    const publisher = publisherName(name);
    if (publisher === null)
      return { ok: false, message: "Give the name the Marketplace shows, 80 characters at most." };
    // One handle, one publisher: its page and its badge name nobody else.
    const named = this.#developers().publisherNamed(handle);
    if (named !== null && answersFor(named) !== answersFor(account))
      return { ok: false, message: `Another publisher goes by ${handle} already.` };
    return {
      ok: true,
      developer: this.#developers().join(account, handle, publisher, new Date().toISOString()),
    };
  }

  /** An Organization joins the Developer Program, as its owner asks: it publishes in its own name. */
  joinAsOrganization(
    handle: string,
    owner: string,
    name: string,
  ): { ok: true; developer: Developer } | { ok: false; message: string } {
    const found = this.owned(handle);
    if (found === null || found.owner !== owner)
      return { ok: false, message: `Only the owner of ${handle} does this.` };
    const publisher = organizationPublisher(found);
    const joined = this.joinDeveloperProgram(publisher, handle, name);
    if (joined.ok) this.#developers().adopt(publisher, handle, owner);
    return joined;
  }

  /** The place of an Organization in the Developer Program, `null` before it joins. */
  organizationDeveloper(
    handle: string,
  ): { developer: Developer; partner: PartnerRequest | null } | null {
    const found = this.owned(handle);
    if (found === null) return null;
    const publisher = organizationPublisher(found);
    const developer = this.#developers().developer(publisher);
    return developer === null
      ? null
      : { developer, partner: this.#developers().partner(publisher) };
  }

  /**
   * Whom an account publishes for: itself, the Organizations it owns, and those of `others` that
   * let it publish (their owner said so, and still owns them) once they joined the program.
   */
  #publishers(account: string, others: readonly Owned[] = []): string[] {
    const store = this.#developers();
    const lent = others.filter((o) => this.owned(o.handle)?.owner === o.owner);
    const mine = this.organizations(account).map(({ handle, owner }) => ({ handle, owner }));
    const organizations = new Set([...mine, ...lent].map(organizationPublisher));
    return [
      account,
      ...[...organizations].filter((publisher) => store.developer(publisher) !== null),
    ];
  }

  /**
   * Opens a publication of `app` on the developer's profile from its source `files` (as
   * `stackforge deploy` lists them), sealed by the developer's device: the files Forgeron Cloud
   * lacks come back in `missing`, for the CLI to send.
   */
  async publish(input: {
    account: string;
    handle: string;
    app: string;
    files: SourceFile[];
    note: string;
    /** The developer's seal over the call that listed the files, and the call's body. */
    seal: DeveloperSeal;
    body: Uint8Array<ArrayBuffer>;
    /** The Organizations that let the account publish in their name. */
    others?: Owned[];
  }): Promise<{ ok: true; submission: Submission } | { ok: false; code: string; message: string }> {
    const store = this.#developers();
    const owner = this.owned(input.app.split(".")[0] ?? "");
    const organization = owner === null ? null : organizationPublisher(owner);
    // An Organization in the program publishes its own apps; else its owner does, as before.
    const account =
      organization !== null && this.#publishers(input.account, input.others).includes(organization)
        ? organization
        : input.account;
    const developer = store.developer(account);
    if (developer === null)
      return {
        ok: false,
        code: "SF6021",
        message:
          "Join the Developer Program first: `stackforge developer join --name <publisher>`.",
      };
    const orgs = this.organizations(input.account).map((o) => o.handle);
    if (!maySubmit(input.app, input.handle, account === organization ? [developer.handle] : orgs))
      return {
        ok: false,
        code: "SF6022",
        message: `${input.app} does not start with your handle (${input.handle}) nor one of your Organizations'.`,
      };
    // An identifier belongs to the account that published it first, whoever has the handle now.
    const profile = store.profileApp(input.app);
    if (profile !== null && profile.account !== account)
      return {
        ok: false,
        code: "SF6022",
        message: `${input.app} is on another developer's profile.`,
      };
    const open = store.openOf(input.app, "profile");
    if (open !== null)
      return {
        ok: false,
        code: "SF6023",
        message: `${input.app} already has a submission in progress (${open.id}): withdraw it first.`,
      };
    const blobs = this.sourceBlobs();
    if (blobs === null)
      return { ok: false, code: "SF7009", message: "Forgeron Cloud keeps no files here." };
    const missing: string[] = [];
    for (const file of input.files)
      if (!missing.includes(file.digest) && !(await blobs.has(blobKey(file.digest))))
        missing.push(file.digest);
    // The seal stays checkable: the signed call's body is kept under its digest.
    await blobs.put(blobKey(`sha256:${input.seal.bodySha256}`), input.body);
    const now = new Date().toISOString();
    const submission: Submission = {
      id: `sub_${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`,
      account,
      sender: input.account,
      target: "profile",
      seal: input.seal,
      publisher: developer.handle,
      app: input.app,
      version: null,
      state: "uploading",
      note: input.note.slice(0, 2000),
      files: input.files,
      missing,
      build: null,
      digest: null,
      paths: [],
      about: null,
      decision: null,
      error: null,
      sealing: null,
      created: now,
      updated: now,
    };
    store.insert(submission);
    return { ok: true, submission };
  }

  /** Builds a submission once every file is there: built for every Organization, then sealed. */
  async startSubmission(
    account: string,
    id: string,
    others?: Owned[],
  ): Promise<
    | { ok: true; submission: Submission }
    | { ok: false; code: string; message: string; missing?: string[] }
  > {
    const store = this.#developers();
    const found = store.get(id);
    if (found === null || !this.#publishers(account, others).includes(found.account))
      return { ok: false, code: "SF7001", message: "There is no such submission." };
    if (found.state !== "uploading") return { ok: true, submission: found };
    const blobs = this.sourceBlobs();
    if (blobs === null)
      return { ok: false, code: "SF7009", message: "Forgeron Cloud keeps no files here." };
    const files: [string, Uint8Array][] = [];
    const missing: string[] = [];
    for (const file of found.files) {
      const bytes = await blobs.get(blobKey(file.digest));
      if (bytes === null) missing.push(file.digest);
      else files.push([file.path, bytes]);
    }
    if (missing.length > 0)
      return {
        ok: false,
        code: "SF7003",
        message: `${missing.length} file(s) are not uploaded yet.`,
        missing,
      };
    const now = () => new Date().toISOString();
    const build = `submission-${id.slice(4).toLowerCase()}`;
    const [owner = ""] = found.app.split(".");
    const orgs = this.organizations(account).map((o) => o.handle);
    const request = {
      app: found.app,
      owner: {
        kind:
          isOrganizationPublisher(found.account) || orgs.includes(owner)
            ? ("organization" as const)
            : ("person" as const),
        handle: owner,
      },
      requestedBy: `@${found.publisher}`,
    };
    const source = await gzipTar(files);
    let started: Awaited<ReturnType<BuildStub["start"]>>;
    let name = build;
    try {
      started = await this.#build(build).start(
        build,
        { ...request, distribution: "catalog" },
        source,
      );
      // A Builds service older than the Marketplace seals no `catalog` version: an internal
      // one without `signedFor` installs in every Organization the same way.
      if (
        !started.ok &&
        started.reason === "invalid_request" &&
        started.detail?.startsWith("distribution")
      ) {
        name = `${build}-i`;
        started = await this.#build(name).start(
          name,
          { ...request, distribution: "internal" },
          source,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: true,
        submission:
          store.update(id, { state: "failed", error: message, missing: [] }, now()) ?? found,
      };
    }
    if (!started.ok)
      return {
        ok: true,
        submission:
          store.update(
            id,
            {
              state: "failed",
              missing: [],
              error: `The build could not start: ${started.reason}${started.detail ? ` (${started.detail})` : ""}.`,
            },
            now(),
          ) ?? found,
      };
    return {
      ok: true,
      submission: store.update(id, { state: "building", build: name, missing: [] }, now()) ?? found,
    };
  }

  /**
   * Moves a building submission on: once Forgeron built and sealed it, it waits for its
   * developer's own seal (`sealSubmission`), an hour at most.
   */
  async #advance(submission: Submission): Promise<Submission> {
    if (submission.state === "waiting-seal")
      return Date.parse(submission.sealing?.expiresAt ?? "") > Date.now()
        ? submission
        : (this.#developers().update(
            submission.id,
            { state: "failed", error: "SF7005: The bundle was not sealed in time.", sealing: null },
            new Date().toISOString(),
          ) ?? submission);
    if (submission.state !== "building" || submission.build === null) return submission;
    const store = this.#developers();
    const now = () => new Date().toISOString();
    const fail = (error: string) =>
      store.update(submission.id, { state: "failed", error }, now()) ?? submission;
    const stub = this.#build(submission.build);
    const status = await stub.status();
    if (status === null) return fail("The build is gone.");
    if (status.state === "queued" || status.state === "running") return submission;
    if (status.state === "failed")
      return fail(
        `The build failed (${status.failure?.reason ?? "unknown"})${status.failure?.detail ? `: ${status.failure.detail}` : ""}.`,
      );
    if (status.state === "built") {
      const seal = this.env.SF_SEAL;
      if (seal === undefined) return fail("No Seal Worker is bound.");
      const sealed = await seal.seal(submission.build);
      if (!sealed.ok) return fail(`The Seal Worker did not seal it: ${sealed.reason}.`);
    }
    const record = await stub.record();
    const statement = record?.statement as
      | { predicate?: { app?: { version?: string }; builtAt?: string } }
      | null
      | undefined;
    const version = statement?.predicate?.app?.version;
    if (record?.digest == null || !statement || version === undefined)
      return fail("The sealed build has no statement.");
    if (store.taken(submission.app, version))
      return (
        store.update(
          submission.id,
          {
            state: "failed",
            version,
            error: `SF6024: ${submission.app} ${version} is already on your profile: raise the version in the manifest.`,
          },
          now(),
        ) ?? submission
      );
    const builtAt = Date.parse(statement.predicate?.builtAt ?? now());
    return (
      store.update(
        submission.id,
        {
          state: "waiting-seal",
          version,
          digest: record.digest,
          sealing: {
            bundle: record.digest,
            statement: toBase64(new TextEncoder().encode(JSON.stringify(statement))),
            expiresAt: new Date(builtAt + SEAL_MS).toISOString(),
          },
        },
        now(),
      ) ?? submission
    );
  }

  /**
   * The developer's own seal on a submission Forgeron built and sealed: `entry` signs the same
   * statement, with the certificate of the device that sent it (the caller checked both). With
   * the two seals, it is a release of their profile, private until they share it.
   */
  async sealSubmission(
    account: string,
    id: string,
    entry: SignatureEntry,
    others?: Owned[],
  ): Promise<{ ok: true; submission: Submission } | { ok: false; code: string; message: string }> {
    const store = this.#developers();
    const submission = await this.submission(account, id, others);
    if (submission === null)
      return { ok: false, code: "SF7001", message: "There is no such submission." };
    const { sealing, version, build } = submission;
    if (submission.state !== "waiting-seal" || !sealing || version === null || build === null)
      return { ok: false, code: "SF7005", message: "This submission does not wait for a seal." };
    if (entry.role !== "publisher" || entry.dsseEnvelope.payload !== sealing.statement)
      return { ok: false, code: "SF6003", message: "The seal is not of this bundle's statement." };
    const built = await this.#build(build).files();
    if (built === null)
      return { ok: false, code: "SF7009", message: "The sealed build has no files." };
    const files = addSeal(built, entry);
    const { bundle: digest } = sealing;
    const bucket = this.#blobs();
    for (const [path, bytes] of Object.entries(files))
      await bucket.put(systemKey(digest, path), bytes);
    const about = aboutOf(files);
    const at = new Date().toISOString();
    if (store.taken(submission.app, version))
      return { ok: false, code: "SF6024", message: `${submission.app} ${version} is published.` };
    store.release({
      app: submission.app,
      version,
      account: submission.account,
      publisher: submission.publisher,
      digest,
      paths: Object.keys(files),
      about,
      submission: submission.id,
      provenance: "forgeron-cloud",
      seal: submission.seal,
      published: at,
    });
    const published = store.update(
      submission.id,
      { state: "published", paths: Object.keys(files), about, sealing: null },
      at,
    );
    return { ok: true, submission: published ?? submission };
  }

  /** One submission of `account` (any, for a reviewer: `account` null), moved on. */
  async submission(
    account: string | null,
    id: string,
    others?: Owned[],
  ): Promise<Submission | null> {
    const found = this.#developers().get(id);
    if (found === null) return null;
    if (account !== null && !this.#publishers(account, others).includes(found.account)) return null;
    return this.#advance(found);
  }

  /** The account's submissions, newest first, each moved on. */
  async submissionsOf(account: string, others?: Owned[]): Promise<Submission[]> {
    const list = this.#publishers(account, others)
      .flatMap((publisher) => this.#developers().ofAccount(publisher))
      .sort((a, b) => (a.created < b.created ? 1 : -1));
    return Promise.all(list.map((s) => this.#advance(s)));
  }

  /** What reviewers see: the submissions waiting, oldest first, and the latest decisions. */
  async reviewQueue(): Promise<{ waiting: Submission[]; decided: Submission[] }> {
    const open = await Promise.all(
      this.#developers()
        .open()
        .map((s) => this.#advance(s)),
    );
    return {
      waiting: open.filter((s) => s.state === "in-review"),
      decided: this.#developers().decided(),
    };
  }

  /**
   * A reviewer's decision on a submission in review: T-200 publishes it in the Marketplace,
   * T-4xx asks for a new version, T-5xx refuses it. Any decision but T-200 needs its reason.
   */
  async decideSubmission(
    id: string,
    code: string,
    reason: string,
    by: string,
  ): Promise<{ ok: true; submission: Submission } | { ok: false; message: string }> {
    const store = this.#developers();
    const found = store.get(id);
    if (found === null) return { ok: false, message: "There is no such submission." };
    if (found.state !== "in-review")
      return { ok: false, message: `This submission is ${found.state}, not in review.` };
    if (!isDecisionCode(code)) return { ok: false, message: `${code} is not a decision code.` };
    const why = reason.trim().slice(0, 2000);
    if (code !== "T-200" && why === "")
      return { ok: false, message: "Say why: the developer reads it." };
    const decision = DECISIONS[code];
    const at = new Date().toISOString();
    if (decision.outcome === "published") {
      if (found.version === null || found.digest === null || found.about === null)
        return { ok: false, message: "This submission has no sealed version." };
      store.publish({
        app: found.app,
        publisher: found.publisher,
        version: found.version,
        digest: found.digest,
        paths: found.paths,
        about: found.about,
        submission: found.id,
        published: at,
      });
      // Its profile entry (an app published since the profile exists) is in the Marketplace now.
      const entry = store.profileApp(found.app);
      if (entry !== null) store.setVisibility(found.app, "marketplace", entry.share, at);
    }
    const submission = store.update(
      id,
      { state: decision.outcome, decision: { code, label: decision.label, reason: why, by, at } },
      at,
    );
    if (decision.outcome === "published") await this.#approveListed(found.app);
    return { ok: true, submission: submission ?? found };
  }

  /** The developer withdraws a submission not decided yet (T-900). */
  withdrawSubmission(
    account: string,
    id: string,
    others?: Owned[],
  ): { ok: true; submission: Submission } | { ok: false; message: string } {
    const store = this.#developers();
    const found = store.get(id);
    if (found === null || !this.#publishers(account, others).includes(found.account))
      return { ok: false, message: "There is no such submission." };
    if (!["uploading", "building", "waiting-seal", "in-review"].includes(found.state))
      return { ok: false, message: `This submission is ${found.state}: it cannot be withdrawn.` };
    const at = new Date().toISOString();
    const submission = store.update(
      id,
      {
        state: "withdrawn",
        decision: {
          code: WITHDRAWN.code,
          label: WITHDRAWN.label,
          reason: "",
          by: `@${found.publisher}`,
          at,
        },
      },
      at,
    );
    return { ok: true, submission: submission ?? found };
  }

  /**
   * The developer asks for a place in the Marketplace for the latest release of `app`: listed
   * at once when it asks for nothing the listed version did not, else waiting for a reviewer.
   */
  async requestMarketplace(
    account: string,
    app: string,
    note: string,
    others?: Owned[],
  ): Promise<
    | { ok: true; submission: Submission; listed: boolean }
    | { ok: false; code: string; message: string }
  > {
    const store = this.#developers();
    const entry = store.profileApp(app);
    if (entry === null || !this.#publishers(account, others).includes(entry.account))
      return { ok: false, code: "SF6026", message: `${app} is not an app of your profile.` };
    if (entry.visibility === "private" || entry.visibility === "shared")
      return {
        ok: false,
        code: "SF6027",
        message: `${app} is ${entry.visibility}: make it public first (it asks a verification).`,
      };
    const release = store.releaseOf(app, entry.latest);
    if (release === null)
      return { ok: false, code: "SF6026", message: `${app} has no release yet.` };
    const listed = store.listing(app);
    if (listed?.version === release.version)
      return {
        ok: false,
        code: "SF6025",
        message: `${app} ${release.version} is already in the Marketplace: publish a new version.`,
      };
    const open = store.openOf(app, "marketplace");
    if (open !== null)
      return {
        ok: false,
        code: "SF6023",
        message: `${app} already has a request in progress (${open.id}): withdraw it first.`,
      };
    const at = new Date().toISOString();
    const submission: Submission = {
      id: `sub_${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`,
      account: entry.account,
      sender: account,
      target: "marketplace",
      seal: release.seal,
      publisher: release.publisher,
      app,
      version: release.version,
      state: "in-review",
      note: note.slice(0, 2000),
      files: [],
      missing: [],
      build: null,
      digest: release.digest,
      paths: release.paths,
      about: release.about,
      decision: null,
      error: null,
      sealing: null,
      created: at,
      updated: at,
    };
    store.insert(submission);
    if (listed === null || !asksNothingNew(release.about, listed.about))
      return { ok: true, submission, listed: false };
    // Same permissions as the listed version: no one needs to read it again (T-200 by Forgeron).
    store.publish(this.#listingOf(release, submission.id, at));
    store.setVisibility(app, "marketplace", entry.share, at);
    const decided = store.update(
      submission.id,
      {
        state: "published",
        decision: {
          code: "T-200",
          label: DECISIONS["T-200"].label,
          reason: "It asks for no permission the listed version did not.",
          by: "forgeron",
          at,
        },
      },
      at,
    );
    await this.#approveListed(app);
    return { ok: true, submission: decided ?? submission, listed: true };
  }

  #listingOf(release: Release, submission: string, at: string): Listing {
    return {
      app: release.app,
      publisher: release.publisher,
      version: release.version,
      digest: release.digest,
      paths: release.paths,
      about: release.about,
      submission,
      published: at,
    };
  }

  /** Who may install `app` of a profile: private, shared by link, public. Never the Marketplace. */
  setAppVisibility(
    account: string,
    app: string,
    visibility: Visibility,
    others?: Owned[],
  ): { ok: true; app: ProfileApp } | { ok: false; code: string; message: string } {
    const store = this.#developers();
    const entry = store.profileApp(app);
    if (entry === null || !this.#publishers(account, others).includes(entry.account))
      return { ok: false, code: "SF6026", message: `${app} is not an app of your profile.` };
    if (!VISIBILITIES.includes(visibility) || visibility === "marketplace")
      return {
        ok: false,
        code: "SF6028",
        message: "Choose private, shared or public: the Marketplace is asked with `submit`.",
      };
    if (visibility === "public") {
      const release = store.releaseOf(app, entry.latest);
      if (release === null || release.about.summary.trim() === "")
        return {
          ok: false,
          code: "SF6029",
          message: "A public app says what it does: give app.summary in its manifest.",
        };
    }
    const at = new Date().toISOString();
    if (entry.visibility === "marketplace") store.unlist(app);
    const share =
      visibility === "private"
        ? null
        : (entry.share ??
          [...crypto.getRandomValues(new Uint8Array(12))]
            .map((b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32])
            .join("")
            .padEnd(16, "x"));
    store.setVisibility(app, visibility, share, at);
    return { ok: true, app: store.profileApp(app) ?? entry };
  }

  /** A new secret for the share link: the old one stops working. */
  rotateShare(
    account: string,
    app: string,
    others?: Owned[],
  ): { ok: true; app: ProfileApp } | { ok: false; code: string; message: string } {
    const store = this.#developers();
    const entry = store.profileApp(app);
    if (entry === null || !this.#publishers(account, others).includes(entry.account))
      return { ok: false, code: "SF6026", message: `${app} is not an app of your profile.` };
    if (entry.share === null)
      return { ok: false, code: "SF6028", message: `${app} is private: it has no link.` };
    const share = [...crypto.getRandomValues(new Uint8Array(16))]
      .map((b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32])
      .join("");
    this.#developers().setVisibility(app, entry.visibility, share, new Date().toISOString());
    return { ok: true, app: this.#developers().profileApp(app) ?? entry };
  }

  /** The apps on an account's profile, each with its releases. */
  profileOf(
    account: string,
    others?: Owned[],
  ): {
    developer: Developer | null;
    apps: (ProfileApp & { releases: Release[] })[];
  } {
    const store = this.#developers();
    return {
      developer: store.developer(account),
      apps: this.#publishers(account, others)
        .flatMap((publisher) => store.profileApps(publisher))
        .map((a) => ({ ...a, releases: store.releases(a.app) })),
    };
  }

  /** One app of a profile as its developer sees it, or `null`. */
  profileApp(
    account: string,
    app: string,
    others?: Owned[],
  ): (ProfileApp & { releases: Release[] }) | null {
    return this.profileOf(account, others).apps.find((a) => a.app === app) ?? null;
  }

  /** What anyone may see of a developer: their public and Marketplace apps. */
  publicProfile(handle: string): {
    developer: Developer;
    partner: boolean;
    apps: { app: string; version: string; visibility: Visibility; about: About }[];
  } | null {
    const store = this.#developers();
    const publisher = store.publisherNamed(handle);
    if (publisher === null) return null;
    const developer = store.developer(publisher);
    if (developer === null) return null;
    const apps = store
      .profileApps(developer.account)
      .filter((a) => a.visibility === "public" || a.visibility === "marketplace")
      .flatMap((a) => {
        const release = store.releaseOf(a.app, a.latest);
        return release === null
          ? []
          : [{ app: a.app, version: a.latest, visibility: a.visibility, about: release.about }];
      });
    return { developer, partner: store.partner(developer.account)?.state === "partner", apps };
  }

  /**
   * What the install page of `app` shows to whoever opens it: the Marketplace version when
   * listed, else the latest. `null` when the app is private, or shared and `share` is not its
   * link's secret: the page then does not say the app exists.
   */
  publicApp(
    app: string,
    share: string | null,
  ): {
    app: string;
    version: string;
    visibility: Visibility;
    publisher: string;
    name: string;
    about: About;
    shared: boolean;
    partner: boolean;
  } | null {
    const store = this.#developers();
    const entry = store.profileApp(app);
    if (entry === null) return null;
    const open =
      entry.visibility === "public" ||
      entry.visibility === "marketplace" ||
      (entry.visibility === "shared" && share !== null && share === entry.share);
    if (!open) return null;
    const listed = entry.visibility === "marketplace" ? store.listing(app) : null;
    const release = store.releaseOf(app, listed?.version ?? entry.latest);
    if (release === null) return null;
    const developer = store.developer(entry.account);
    return {
      app,
      version: release.version,
      visibility: entry.visibility,
      publisher: developer?.handle ?? entry.publisher,
      name: developer?.name ?? entry.publisher,
      about: release.about,
      shared: entry.visibility === "shared",
      partner: store.partner(entry.account)?.state === "partner",
    };
  }

  /** The developer asks to become a Partner: Forgeron checks who is in the organization. */
  requestPartner(
    account: string,
    note: string,
  ): { ok: true; request: PartnerRequest } | { ok: false; code: string; message: string } {
    const store = this.#developers();
    if (store.developer(account) === null)
      return { ok: false, code: "SF6021", message: "Join the Developer Program first." };
    const current = store.partner(account);
    if (current?.state === "partner")
      return { ok: false, code: "SF6030", message: "You are a Partner already." };
    if (note.trim() === "")
      return {
        ok: false,
        code: "SF6031",
        message: "Say who is in the organization behind these apps: the reviewer reads it.",
      };
    store.askPartner(account, note.trim().slice(0, 2000), new Date().toISOString());
    return { ok: true, request: store.partner(account) as PartnerRequest };
  }

  /** The account's request, `null` before it asks. */
  partnerOf(account: string): PartnerRequest | null {
    return this.#developers().partner(account);
  }

  /** What reviewers read: the requests, those waiting first. */
  partnerQueue(): PartnerRequest[] {
    return this.#developers().partnerRequests();
  }

  /** A reviewer's answer to a request: a Partner badge, or the reason it is not given. */
  async decidePartner(
    account: string,
    partner: boolean,
    reason: string,
    by: string,
  ): Promise<{ ok: true; approved: string[] } | { ok: false; message: string }> {
    const store = this.#developers();
    if (store.partner(account)?.state !== "asking")
      return { ok: false, message: "This developer has no request waiting." };
    if (!partner && reason.trim() === "")
      return { ok: false, message: "Say why: the developer reads it." };
    store.decidePartner(
      account,
      partner,
      reason.trim().slice(0, 2000),
      by,
      new Date().toISOString(),
    );
    const approved: string[] = [];
    if (partner)
      for (const { app } of store.profileApps(account))
        if (await this.#approveListed(app)) approved.push(app);
    return { ok: true, approved };
  }

  /** Forgeron takes the badge back: the approvals of its apps end, and go on the revocation list. */
  async endPartner(
    account: string,
    reason: string,
    by: string,
  ): Promise<{ ok: true; ended: string[]; revoked: boolean } | { ok: false; message: string }> {
    if (reason.trim() === "") return { ok: false, message: "Say why: the developer reads it." };
    const now = new Date().toISOString();
    if (!this.#developers().endPartner(account, reason.trim().slice(0, 2000), by, now))
      return { ok: false, message: "This developer is not a Partner." };
    return { ok: true, ...(await this.#endApprovals(account, "policy")) };
  }

  async #endApprovals(
    publisher: string,
    reason: NewRevocation["reason"],
  ): Promise<{ ended: string[]; revoked: boolean }> {
    const ended = this.#grants().endApprovals(publisher, new Date().toISOString());
    let revoked = true;
    for (const subject of ended)
      revoked =
        (await this.#revokeQuietly({ kind: "partner-approval", subject, reason })) && revoked;
    return { ended, revoked };
  }

  /** Revokes `entry`; `false`, and why in the logs, when the Seal Worker cannot. */
  async #revokeQuietly(entry: NewRevocation): Promise<boolean> {
    try {
      const done = await this.revoke(entry);
      if (!done.ok) console.error(JSON.stringify({ revoke: entry.subject, reason: done.reason }));
      return done.ok;
    } catch (error) {
      console.error(JSON.stringify({ revoke: entry.subject, error: String(error) }));
      return false;
    }
  }

  // --- what Forgeron grants in advance (C9) ---

  #grantStore: GrantStore | undefined;

  #grants(): GrantStore {
    this.#grantStore ??= new GrantStore(this.ctx.storage.sql);
    return this.#grantStore;
  }

  /**
   * The badge of an app of a Partner, once a reviewer read it: an approval for the permissions of
   * its version in the Marketplace, for a year. The one held is kept while it still covers them
   * and has a month left. Whether the app has one now; without a review key, it has none yet.
   */
  async #approveListed(app: string): Promise<boolean> {
    const store = this.#developers();
    const listing = store.listing(app);
    const entry = store.profileApp(app);
    if (listing === null || entry === null) return false;
    if (store.partner(entry.account)?.state !== "partner") return false;
    const permissionCeiling = listing.about.permissions.map((p) => p.permission);
    const inAMonth = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const held = this.#grants().approvalOf(app, inAMonth)?.document;
    if (held && permissionCeiling.every((p) => held.permissionCeiling.includes(p))) return true;
    // The account that answers for it: an Organization's is its owner's.
    const account = answersFor(entry.account);
    try {
      const signed = await this.env.SF_SEAL?.approvePartner({
        app,
        publisher: { account, handle: listing.publisher },
        permissionCeiling,
        submission: listing.submission,
      });
      if (signed?.ok) {
        this.#grants().keepApproval(signed, entry.account);
        return true;
      }
      console.error(JSON.stringify({ partner: app, reason: signed?.reason ?? "no Seal Worker" }));
    } catch (error) {
      // A Seal Worker from before grants has no such method.
      console.error(JSON.stringify({ partner: app, error: String(error) }));
    }
    return false;
  }

  /** Grants exceptional permissions in advance: the Seal Worker signs, every install gets it. */
  async grantClearance(
    input: NewClearance,
    note: string,
    by: string,
  ): Promise<{ ok: true; clearance: AdvanceClearance } | { ok: false; reason: GrantRefusal }> {
    const seal = this.env.SF_SEAL;
    if (seal === undefined) return { ok: false, reason: "not_configured" };
    const signed = await seal.clear(input);
    if (!signed.ok) return signed;
    this.#grants().keepClearance(signed, note.slice(0, 2000), by);
    return { ok: true, clearance: signed.document };
  }

  /** Every Clearance granted, newest first. */
  clearances(): KeptClearance[] {
    return this.#grants().clearances();
  }

  /** The Clearances `account` may use: those that name it, its Organizations or their apps. */
  clearancesOf(account: string, handle: string): KeptClearance[] {
    const organizations = this.organizations(account).map((o) => o.handle);
    return this.#grants().ofPublisher(
      { account, organizations, handles: [handle, ...organizations] },
      new Date().toISOString(),
    );
  }

  /**
   * Takes a Clearance back: no install gets it any more, and it goes on the revocation list for
   * the servers that hold a copy (`revoked`). Versions already installed keep running.
   */
  async withdrawClearance(id: string): Promise<{ ok: boolean; revoked: boolean }> {
    if (!this.#grants().withdrawClearance(id, new Date().toISOString()))
      return { ok: false, revoked: false };
    const entry = { kind: "clearance", subject: id, reason: "right-withdrawn" } as const;
    return { ok: true, revoked: await this.#revokeQuietly(entry) };
  }

  /** What Forgeron granted that may matter to an install, for the Organization to check. */
  grantsFor(place: InstallPlace): TrustEnvelope[] {
    return this.#grants().forInstall(place, new Date().toISOString());
  }

  /**
   * Step 3 of an app's way out, production: Forgeron seals a bundle the developer built
   * themselves (`bundle` is the digest of the .sfb they uploaded with `PUT /v1/blobs`), which the
   * developer seals too. Not to be confused with a Countersign, by which an Organization vouches
   * for a developer (attestations.ts).
   * Only
   * members of the Developer Program, only for their own identifiers, only with a clean run of
   * the Static Analyser that ended in this bundle, and never for `system.*` or `feature.*`
   * permissions. Nothing is built and no source is seen; the signature.json comes back.
   */
  async sealBundle(input: {
    account: string;
    handle: string;
    app: string;
    bundle: string;
    via: "workstation" | "ci" | "service-key";
    analysis: { analyzer: string; errors: number; warnings: number; bundle: string };
    /** The Organizations that let the account publish in their name. */
    others?: Owned[];
  }): Promise<
    | { ok: true; digest: string; version: string; signature: unknown; logIndex: number | null }
    | { ok: false; code: string; message: string }
  > {
    const store = this.#developers();
    const joined = this.#publishers(input.account, input.others).filter(
      (publisher) => store.developer(publisher) !== null,
    );
    if (joined.length === 0)
      return {
        ok: false,
        code: "SF6021",
        message:
          "Join the Developer Program first: `stackforge developer join --name <publisher>`.",
      };
    const orgs = [
      ...this.organizations(input.account).map((o) => o.handle),
      ...joined.flatMap((publisher) =>
        isOrganizationPublisher(publisher) ? [store.developer(publisher)?.handle ?? ""] : [],
      ),
    ];
    if (!maySubmit(input.app, input.handle, orgs))
      return {
        ok: false,
        code: "SF6022",
        message: `${input.app} does not start with your handle (${input.handle}) nor one of your Organizations'.`,
      };
    const seal = this.env.SF_SEAL;
    if (seal === undefined || typeof seal.countersign !== "function")
      return {
        ok: false,
        code: "SF7012",
        message: "Sealing a bundle built elsewhere is not live on this Forgeron Cloud yet.",
      };
    const blobs = this.sourceBlobs();
    if (blobs === null)
      return { ok: false, code: "SF7009", message: "Forgeron Cloud keeps no files here." };
    const archive = await blobs.get(blobKey(input.bundle));
    if (archive === null)
      return { ok: false, code: "SF7003", message: "The bundle is not uploaded yet." };
    // An identifier belongs to the account that published it first, whoever has the handle now.
    const profile = store.profileApp(input.app);
    if (
      profile !== null &&
      !this.#publishers(input.account, input.others).includes(profile.account)
    )
      return {
        ok: false,
        code: "SF6022",
        message: `${input.app} is on another developer's profile.`,
      };
    const [owner = ""] = input.app.split(".");
    const done = await seal.countersign({
      archive: archive as Uint8Array<ArrayBuffer>,
      app: input.app,
      owner: { kind: orgs.includes(owner) ? "organization" : "person", handle: owner },
      signer: { identity: `@${input.handle}`, via: input.via },
      analysis: input.analysis,
      cleared: this.#grants().openTo(
        input.app,
        { account: input.account, organizations: orgs },
        new Date().toISOString(),
      ),
    });
    if (!done.ok)
      return {
        ok: false,
        code: SEAL_CODES[done.reason] ?? "SF7012",
        message: `Forgeron did not seal it: ${done.reason}${done.detail === undefined ? "" : ` (${done.detail})`}.`,
      };
    const record: Countersigned = {
      digest: done.digest,
      app: input.app,
      version: done.version,
      account: input.account,
      via: input.via,
      analysis: {
        analyzer: input.analysis.analyzer,
        errors: input.analysis.errors,
        warnings: input.analysis.warnings,
      },
      logIndex: done.logIndex,
      created: new Date().toISOString(),
    };
    store.recordCountersigned(record);
    return {
      ok: true,
      digest: done.digest,
      version: done.version,
      logIndex: done.logIndex,
      signature: {
        format: "stackforge.signature/1",
        subject: done.digest,
        signatures: [done.seal],
      },
    };
  }

  /**
   * A key for a CI job. It counter-signs bundles (and uploads them), nothing else, for 90 days;
   * the secret comes back once and only its hash is kept.
   */
  async createServiceKey(
    account: string,
    name: string,
  ): Promise<
    { ok: true; key: ServiceKey; secret: string } | { ok: false; code: string; message: string }
  > {
    const store = this.#developers();
    if (store.developer(account) === null)
      return {
        ok: false,
        code: "SF6021",
        message:
          "Join the Developer Program first: `stackforge developer join --name <publisher>`.",
      };
    const label = name.trim().slice(0, 60);
    if (label === "")
      return { ok: false, code: "SF7001", message: "A service key needs a name (the CI job)." };
    const now = new Date();
    const active = store
      .serviceKeys(account)
      .filter((k) => k.revoked === null && k.expires > now.toISOString());
    if (active.length >= 10)
      return {
        ok: false,
        code: "SF6034",
        message: "Ten service keys are active: revoke one first.",
      };
    const id = `key_${ulid(now.getTime(), crypto.getRandomValues(new Uint8Array(10)))}`;
    const random = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const secret = `sfk_${id.slice(4)}_${random}`;
    const key: ServiceKey = {
      id,
      account,
      name: label,
      created: now.toISOString(),
      expires: new Date(now.getTime() + 90 * 86_400_000).toISOString(),
      revoked: null,
      lastUsed: null,
    };
    store.addServiceKey(key, await sha256Hex(secret));
    return { ok: true, key, secret };
  }

  serviceKeys(account: string): ServiceKey[] {
    return this.#developers().serviceKeys(account);
  }

  revokeServiceKey(account: string, id: string): boolean {
    return this.#developers().revokeServiceKey(account, id, new Date().toISOString());
  }

  /** Who a service key's secret stands for, `null` when it is unknown, revoked or expired. */
  async authorizeServiceKey(secret: string): Promise<{ account: string; handle: string } | null> {
    if (!secret.startsWith("sfk_")) return null;
    const store = this.#developers();
    const key = store.serviceKeyByHash(await sha256Hex(secret), new Date().toISOString());
    if (key === null) return null;
    const developer = store.developer(key.account);
    return developer === null ? null : { account: key.account, handle: developer.handle };
  }

  /** What the account had counter-signed. */
  countersigned(account: string): Countersigned[] {
    return this.#developers().countersignedOf(account);
  }

  /** Whether the account owns the Organization whose owner reviews the Marketplace. */
  isReviewer(account: string): boolean {
    const org = this.#find(this.env.SF_REVIEW_ORG ?? "forgeronsh");
    return org !== null && org.owner === account;
  }

  /**
   * Installs a release of a developer's profile in `handle`, as its admin asks: the Marketplace
   * version when listed, the latest when public, one with the link's secret when shared, and in
   * the developer's own Organizations when private.
   */
  async installRelease(
    handle: string,
    app: string,
    by: string,
    share?: string,
  ): Promise<{ ok: true; version: string } | { ok: false; message: string }> {
    const store = this.#developers();
    const entry = store.profileApp(app);
    if (entry === null) return { ok: false, message: `${app} is not on a developer's profile.` };
    const org = this.#find(readPlace(handle)?.organization ?? "");
    if (org === null) return { ok: false, message: `${handle} is not an Organization.` };
    const mine = org.owner === answersFor(entry.account);
    const allowed =
      mine ||
      entry.visibility === "public" ||
      entry.visibility === "marketplace" ||
      (entry.visibility === "shared" && share !== undefined && share === entry.share);
    if (!allowed)
      return { ok: false, message: `${app} is private: its developer did not share it.` };
    const listed = entry.visibility === "marketplace" ? store.listing(app) : null;
    const release = store.releaseOf(app, listed?.version ?? entry.latest);
    if (release === null) return { ok: false, message: `${app} has no release.` };
    await this.prepareTrust(handle);
    const result = await this.#org(handle).installStored(release.digest, release.paths, {
      approval: by,
    });
    return result.ok
      ? { ok: true, version: release.version }
      : { ok: false, message: `${result.code}: ${result.message}` };
  }

  /** The Marketplace's apps of the developers: their published versions. */
  listings(): {
    app_id: string;
    version: string;
    publisher: string;
    published: string;
    about: About;
  }[] {
    const revoked = this.#revokedBundles();
    return this.#developers()
      .listings()
      .filter((l) => !revoked.has(l.digest))
      .map((l) => ({
        app_id: l.app,
        version: l.version,
        publisher: l.publisher,
        published: l.published,
        about: l.about,
      }));
  }

  /** Installs a published app of a developer in an Organization, as its admin asks. */
  async installListing(
    handle: string,
    app: string,
    by: string,
  ): Promise<{ ok: true; version: string } | { ok: false; message: string }> {
    const listing = this.#developers().listing(app);
    if (listing === null) return { ok: false, message: `${app} is not in the Marketplace.` };
    // The admin saw the app's permissions in the Marketplace before installing: their approval.
    await this.prepareTrust(handle);
    const result = await this.#org(handle).installStored(listing.digest, listing.paths, {
      approval: by,
    });
    return result.ok
      ? { ok: true, version: listing.version }
      : { ok: false, message: `${result.code}: ${result.message}` };
  }

  /**
   * Brings one Organization up to date: Forgeron's newer authorities in its trust root, and
   * each system app at its released version, and each base app it has installed: one that asks for
   * more access waits for an admin. Never installs a base app, removes or downgrades anything.
   */
  async reconcileOrganization(handle: string): Promise<Reconciled> {
    const org = this.#org(handle);
    const trusted = await this.prepareTrust(handle);
    const apps: Reconciled["apps"] = [];
    const rows = this.ctx.storage.sql
      .exec("SELECT app, digest, version, paths, clearances, kind FROM system_app ORDER BY app")
      .toArray();
    for (const row of rows) {
      const app = String(row.app);
      const digest = String(row.digest);
      const base = String(row.kind) === "base";
      try {
        const state = (await org.installState(app)) as InstallState | null;
        if (base) {
          const history = (await org.installHistory(app)) as HistoryEntry[];
          const update = baseUpdate(state, history, { digest, version: String(row.version) });
          if (update === "skip") continue;
          if (update === "waiting") {
            apps.push({ app, outcome: "waiting-approval" });
            continue;
          }
        }
        if (state?.current?.digest === digest) {
          // Installed before pages were kept: they are kept now.
          if (!(await org.assetsKept(digest)))
            await org.keepStoredAssets(digest, JSON.parse(String(row.paths)) as string[]);
          apps.push({ app, outcome: "already-live" });
          continue;
        }
        const clearances = JSON.parse(String(row.clearances)) as TrustEnvelope[];
        const result = await org.installStored(digest, JSON.parse(String(row.paths)) as string[], {
          // A base app was the admin's choice: more access asks them again.
          ...(base ? {} : { approval: "forgeron" }),
          ...(clearances.length > 0 ? { clearances } : {}),
        });
        apps.push(
          result.ok
            ? { app, outcome: result.outcome }
            : { app, outcome: "refused", message: `${result.code}: ${result.message}` },
        );
      } catch (error) {
        apps.push({
          app,
          outcome: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { handle, trusted, apps };
  }

  /** Brings every Organization up to date (see `reconcileOrganization`). */
  async reconcile(): Promise<Reconciled[]> {
    await this.#refreshRevocations();
    if (this.#revocationList() !== null && (await this.ctx.storage.getAlarm()) === null)
      await this.#ring(Date.now() + REFRESH_MS);
    const done: Reconciled[] = [];
    for (const handle of this.#handles()) done.push(await this.reconcileOrganization(handle));
    return done;
  }

  /** The address of every instance that answers, main ones included. */
  #handles(): string[] {
    return this.ctx.storage.sql
      .exec(
        `SELECT handle AS address FROM organization WHERE deleting = 0
         UNION SELECT i.address FROM instance i JOIN organization o ON o.handle = i.organization
         WHERE i.deleting = 0 AND o.deleting = 0 ORDER BY address`,
      )
      .toArray()
      .map((r) => String(r.address));
  }

  /** Tries the bucket of the apps' files and the engine of their PDFs, for the smoke test after a deploy. */
  async smokeFiles(): Promise<{ ok: boolean; message?: string }> {
    const bucket = this.env.SF_BLOB_BUCKET;
    const message =
      (bucket === undefined ? "No bucket keeps the files." : await tryFiles(bucket)) ??
      (await tryDocument(this.env.SF_LOADER));
    return message === null ? { ok: true } : { ok: false, message };
  }

  /** Runs a small script in a real box of `compute()`, for the smoke test after their deploy. */
  async smokeCompute(
    size: "small" | "medium" | "large",
  ): Promise<{ ok: boolean; bound: boolean; message?: string; seconds?: number }> {
    if (this.env.SF_COMPUTE_SMALL === undefined) return { ok: false, bound: false };
    const { message, seconds } = await tryCompute(this.env, size);
    return { ok: message === null, bound: true, seconds, ...(message === null ? {} : { message }) };
  }

  /**
   * Short sessions on a test Organization for the post-deploy smoke test. Refused for any
   * Organization whose handle does not start with `smokeci`: a real one is never reachable here.
   */
  async smokeSessions(
    handle: string,
    apps: string[],
  ): Promise<{ ok: true; tokens: Record<string, string> } | { ok: false; message: string }> {
    if (!/^smokeci[a-z0-9]*$/.test(handle))
      return { ok: false, message: "Only a smokeci* Organization has smoke sessions." };
    // The test Organization makes itself the first time, owned by the operator, with the
    // Essentials and the system apps like any other.
    // The test Organization is made again whenever the control plane and its Org Host disagree:
    // listed but the Org Host is new and empty (the move to the EU jurisdiction), or the Org Host
    // holds what a half-made one left. Only a smokeci* handle reaches here, so nothing is lost.
    const listed = this.#find(handle) !== null;
    if (!listed || !(await this.#org(handle).configured())) {
      this.#forget(handle);
      await this.#org(handle).destroy();
    }
    if (!this.#find(handle)) {
      const made = await this.create({
        handle,
        name: "Smoke test",
        owner: "operator",
        adminEmail: "smoke@forgeron.sh",
      });
      if (!made.ok)
        return { ok: false, message: `The test Organization is refused: ${made.reason}.` };
    }
    return { ok: true, ...(await this.#org(handle).smokeSessions(apps)) };
  }

  /** An Organization that answers and the account that owns it; `null` when none does. */
  owned(handle: string): Owned | null {
    const found = this.exists(handle) ? this.#find(handle) : null;
    return found === null ? null : { handle, owner: found.owner };
  }

  /** Takes an Organization off the lists of the control plane. */
  #forget(handle: string): void {
    this.ctx.storage.sql.exec("DELETE FROM organization WHERE handle = ?", handle);
    this.ctx.storage.sql.exec("DELETE FROM revocation_sent WHERE handle = ?", handle);
  }

  /** An Organization's name and owner, for the operator. */
  describe(handle: string): { name: string; owner: string } | null {
    const found = this.#find(handle);
    return found === null ? null : { name: found.name, owner: found.owner };
  }

  /** The Org Host of the instance at `address`; an Organization's name is its main one's. */
  #org(address: string, region?: Region): DurableObjectStub<OrgHostObject> {
    const { organization, storage } = this.#placeOf(address);
    return regionStub(this.env.SF_ORG_HOST, storage, region ?? this.#regionOf(organization));
  }

  #placeOf(address: string): Place {
    const read = readPlace(address);
    if (read === null || read.instance === null) return mainPlace(address);
    const row = this.ctx.storage.sql
      .exec("SELECT storage FROM instance WHERE address = ?", address)
      .toArray()[0];
    if (row === undefined) throw new Error(`There is no instance at ${address}.`);
    return { organization: read.organization, address, storage: String(row.storage) };
  }

  /** Notes the label a mail's address says by its code (mail-address.ts). */
  noteMailLabel(label: string): void {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO mail_label (code, label) VALUES (?, ?)",
      mailCode(label),
      label,
    );
  }

  // --- the Organizations' own domains ---

  /** Cloudflare for SaaS on the platform's zone; the tests give their own. */
  protected hostnames(): Hostnames | null {
    const { SF_DOMAINS_ZONE: zone, SF_DOMAINS_TOKEN: token } = this.env;
    return zone === undefined || token === undefined ? null : cloudflareHostnames(zone, token);
  }

  /** How the DNS is read; the tests give their own. */
  protected dns(): Lookup {
    return publicDns;
  }

  #ownDomains: OwnDomains | undefined;

  #domains(): OwnDomains {
    const platform = domainsOf(this.env);
    this.#ownDomains ??= new OwnDomains(this.ctx.storage.sql, {
      platform: platform ?? { domain: "" },
      hostnames: platform === null ? null : this.hostnames(),
      dns: this.dns(),
      serve: async (address: string, domains: ServedDomain[]) => {
        await this.#org(address).setDomains(domains);
      },
    });
    return this.#ownDomains;
  }

  /** Whether this platform has a zone for the domains of others. */
  takesDomains(): boolean {
    return domainsOf(this.env) !== null && this.hostnames() !== null;
  }

  domains(address: string): DomainView[] {
    return this.#domains().list(address);
  }

  /** Adds a domain to an app of the instance at `address`, and looks at it at once. */
  async addDomain(
    address: string,
    app: string,
    host: string,
    by: string,
  ): Promise<{ ok: true; domain: DomainView } | { ok: false; message: string }> {
    const org = this.#org(address);
    const found = (await org.apps()).find((a) => a.app === app || a.slug === app);
    if (found === undefined) return { ok: false, message: `There is no app ${app} in ${address}.` };
    if (((await org.appAt(found.slug))?.paths ?? []).length > 0)
      return { ok: false, message: `${found.app} opens at the Organization's own address only.` };
    const added = this.#domains().add(address, found.app, host);
    if (!added.ok) return { ok: false, message: added.message };
    if (added.added) await org.noteDomain(found.app, "domains.add", added.host, by);
    const domain = await this.checkDomain(address, added.host);
    return domain === null
      ? { ok: false, message: `${added.host} was removed meanwhile.` }
      : { ok: true, domain };
  }

  /** Looks at a domain now; `null` when the instance has no such one. */
  async checkDomain(address: string, host: string): Promise<DomainView | null> {
    const domain = await this.#domains().check(address, host);
    await this.#ring();
    return domain;
  }

  /** Has the app's other addresses lead to `host`. */
  async setMainDomain(address: string, host: string, by: string): Promise<boolean> {
    const set = await this.#domains().primary(address, host);
    if (set !== null) await this.#org(address).noteDomain(set.app, "domains.primary", host, by);
    return set !== null;
  }

  async removeDomain(address: string, host: string, by: string): Promise<boolean> {
    const gone = await this.#domains().remove(address, host);
    if (gone !== null) await this.#org(address).noteDomain(gone.app, "domains.remove", host, by);
    return gone !== null;
  }

  /** The instance that answers at `host`, a name outside the platform's domains. */
  domainAt(host: string): Place | null {
    const address = this.#domains().at(host);
    return address === null ? null : this.place(address);
  }

  /** The label behind a code; `null` when no app has it. */
  mailLabel(code: string): string | null {
    const row = this.ctx.storage.sql
      .exec("SELECT label FROM mail_label WHERE code = ?", code)
      .toArray()[0];
    return row === undefined ? null : String(row["label"]);
  }

  /**
   * What the instance at `address` goes by, while it answers; `null` for none. The front door
   * asks before anything else.
   */
  place(address: string): Place | null {
    const read = readPlace(address);
    if (read === null || !this.exists(read.organization)) return null;
    if (read.instance === null) return mainPlace(address);
    const open = this.ctx.storage.sql
      .exec("SELECT 1 FROM instance WHERE address = ? AND deleting = 0", address)
      .toArray();
    return open.length === 0 ? null : this.#placeOf(address);
  }

  /** The region of the Organization at `handle`; Europe while it is not listed. */
  #regionOf(handle: string): Region {
    const row = Array.from(
      this.ctx.storage.sql.exec("SELECT region FROM organization WHERE handle = ?", handle).raw(),
    )[0];
    return parseRegion(row?.[0]) ?? DEFAULT_REGION;
  }

  #find(handle: string): Organization | null {
    const row = Array.from(
      this.ctx.storage.sql
        .exec(
          "SELECT handle, name, owner, created, icon_type, setup_hidden, region FROM organization WHERE handle = ?",
          handle,
        )
        .raw(),
    )[0];
    return row
      ? {
          handle: String(row[0]),
          name: String(row[1]),
          owner: String(row[2]),
          created: Number(row[3]),
          region: parseRegion(row[6]) ?? DEFAULT_REGION,
          icon: row[4] !== null,
          setupHidden: Number(row[5]) === 1,
        }
      : null;
  }

  /** Whether an Organization answers at `handle`. */
  exists(handle: string): boolean {
    const row = Array.from(
      this.ctx.storage.sql.exec("SELECT deleting FROM organization WHERE handle = ?", handle).raw(),
    )[0];
    return row !== undefined && Number(row[0]) === 0;
  }

  /** The name shown at `address`, while it answers: the Organization's, and its instance's. */
  nameOf(address: string): string | null {
    const place = this.place(address);
    const name = place === null ? null : (this.#find(place.organization)?.name ?? null);
    if (name === null || place?.address === place?.organization) return name;
    const row = this.ctx.storage.sql
      .exec("SELECT name FROM instance WHERE address = ?", address)
      .one();
    return `${name} (${String(row.name)})`;
  }

  /** The icon of the Organization at `handle`, while it answers; `null`: none set. */
  iconOf(handle: string): StoredIcon | null {
    if (!this.exists(handle)) return null;
    const row = Array.from(
      this.ctx.storage.sql
        .exec("SELECT icon, icon_type FROM organization WHERE handle = ?", handle)
        .raw(),
    )[0];
    if (row === undefined || row[0] === null || row[1] === null) return null;
    return { bytes: row[0] as ArrayBuffer, type: String(row[1]) as StoredIcon["type"] };
  }

  /** Sets, or with `null` removes, the icon of an Organization its `owner` owns. */
  setIcon(handle: string, owner: string, icon: StoredIcon | null): { ok: boolean } {
    const found = this.#find(handle);
    if (found === null || found.owner !== owner) return { ok: false };
    this.ctx.storage.sql.exec(
      "UPDATE organization SET icon = ?, icon_type = ? WHERE handle = ?",
      icon?.bytes ?? null,
      icon?.type ?? null,
      handle,
    );
    return { ok: true };
  }

  /** Hides the "Finish setting up" card of an Organization its `owner` owns. */
  hideSetup(handle: string, owner: string): { ok: boolean } {
    const found = this.#find(handle);
    if (found === null || found.owner !== owner) return { ok: false };
    this.ctx.storage.sql.exec("UPDATE organization SET setup_hidden = 1 WHERE handle = ?", handle);
    return { ok: true };
  }

  /** The Organizations a developer account owns. */
  organizations(owner: string): Organization[] {
    return Array.from(
      this.ctx.storage.sql
        .exec(
          `SELECT handle, name, owner, created, icon_type, setup_hidden, region FROM organization
           WHERE owner = ? AND deleting = 0 ORDER BY handle`,
          owner,
        )
        .raw(),
      ([handle, name, by, created, iconType, hidden, region]) => ({
        handle: String(handle),
        name: String(name),
        owner: String(by),
        created: Number(created),
        region: parseRegion(region) ?? DEFAULT_REGION,
        icon: iconType !== null,
        setupHidden: Number(hidden) === 1,
      }),
    );
  }

  /**
   * Creates an Organization for the account `owner`: its Org Host learns its handle and trust
   * root, and `adminEmail` is invited into its admin team.
   */
  async create(input: {
    handle: string;
    name: string;
    owner: string;
    adminEmail: string;
    /** The base apps ticked at creation; absent, the Essentials. */
    apps?: string[];
    /** Its icon, already checked by `readIcon`. */
    icon?: StoredIcon;
    /** Where its servers are; absent, Europe. Only an open region is accepted. */
    region?: Region;
  }): Promise<Created | { ok: false; reason: CreateRefusal }> {
    const handle = input.handle.trim().toLowerCase();
    const name = input.name.trim();
    if (!NAME.test(handle)) return { ok: false, reason: "invalid_handle" };
    if (RESERVED_HANDLES.has(handle)) return { ok: false, reason: "reserved_handle" };
    if (name === "" || name.length > 100) return { ok: false, reason: "invalid_name" };
    if (!EMAIL.test(input.adminEmail.trim())) return { ok: false, reason: "invalid_email" };
    const region = input.region ?? DEFAULT_REGION;
    if (!REGIONS[region].available) return { ok: false, reason: "region_unavailable" };
    const created = await this.ctx.blockConcurrencyWhile(async () => {
      if (this.#find(handle)) return { ok: false, reason: "handle_taken" } as const;
      const org = this.#org(handle, region);
      await org.configureOrganization({ handle, root: await this.trustRoot() });
      const invited = await org.invite(input.adminEmail, ["admin"], null);
      const organization = {
        handle,
        name,
        owner: input.owner,
        created: Math.floor(Date.now() / 1000),
        region,
        icon: input.icon !== undefined,
        setupHidden: false,
      };
      this.ctx.storage.sql.exec(
        "INSERT INTO organization (handle, name, owner, created, icon, icon_type, region) VALUES (?, ?, ?, ?, ?, ?, ?)",
        handle,
        name,
        input.owner,
        organization.created,
        input.icon?.bytes ?? null,
        input.icon?.type ?? null,
        region,
      );
      return {
        ok: true,
        organization,
        invitation: { email: invited.email, token: invited.token, expires: invited.expires },
      } as const;
    });
    // Its system apps come with it; an Organization made without them still works, and the
    // next `reconcile` installs them.
    if (created.ok) await this.#firstApps(handle, input.apps ?? [...ESSENTIALS]);
    return created;
  }

  /** The apps a new instance starts with: the system ones, and those `wanted` that are released. */
  async #firstApps(address: string, wanted: string[]): Promise<void> {
    await this.reconcileOrganization(address).catch((error: unknown) =>
      console.error(JSON.stringify({ reconcile: address, error: String(error) })),
    );
    // The base apps not released yet wait in the Marketplace.
    const released = new Set(this.marketplace().map((a) => a.app_id));
    for (const app of wanted.filter((a) => released.has(a)))
      await this.installBaseApp(address, app).catch((error: unknown) =>
        console.error(JSON.stringify({ install: app, handle: address, error: String(error) })),
      );
  }

  /** The instances of an Organization that answer, its main one first. */
  instances(organization: string): InstanceView[] {
    const found = this.exists(organization) ? this.#find(organization) : null;
    if (found === null) return [];
    const others = this.ctx.storage.sql
      .exec(
        "SELECT address, name FROM instance WHERE organization = ? AND deleting = 0 ORDER BY address",
        organization,
      )
      .toArray()
      .map(({ address, name }) => ({
        name: instanceOf(String(address)),
        title: String(name),
        address: String(address),
      }));
    return [{ name: MAIN_INSTANCE, title: found.name, address: organization }, ...others];
  }

  /**
   * Opens another instance of an Organization, which shares nothing with the main one: its
   * storage and keys go by its own id. `adminEmail` is invited into its admin team.
   */
  async createInstance(input: {
    organization: string;
    name: string;
    title: string;
    adminEmail: string;
  }): Promise<
    | { ok: true; instance: InstanceView; invitation: Created["invitation"] }
    | { ok: false; message: string }
  > {
    const { organization } = input;
    const name = input.name.trim().toLowerCase();
    const title = input.title.trim();
    const address = `${organization}--${name}`;
    if (!this.exists(organization))
      return { ok: false, message: `There is no Organization ${organization}.` };
    if (readPlace(address) === null)
      return { ok: false, message: "An instance's name is 1 to 20 lower-case letters and digits." };
    if (name === MAIN_INSTANCE)
      return { ok: false, message: `\`${MAIN_INSTANCE}\` is the Organization's first instance.` };
    if (address.length + ADMIN_PREFIX > LABEL_MAX)
      return {
        ok: false,
        message: `\`${address}\` leaves no room for the names of apps in its addresses: choose a shorter name.`,
      };
    if (title === "" || title.length > 100)
      return { ok: false, message: "The title is empty or over 100 characters." };
    if (!EMAIL.test(input.adminEmail.trim()))
      return { ok: false, message: "The admin's address is not an email address." };
    const created = await this.ctx.blockConcurrencyWhile(async () => {
      const taken = this.ctx.storage.sql
        .exec("SELECT deleting FROM instance WHERE address = ?", address)
        .toArray()[0];
      if (taken !== undefined)
        return {
          ok: false,
          message:
            Number(taken.deleting) === 1
              ? `${organization} is still erasing its instance ${name}: delete it again.`
              : `${organization} has an instance ${name} already.`,
        } as const;
      const now = Date.now();
      const storage = `inst_${ulid(now, crypto.getRandomValues(new Uint8Array(10)))}`;
      const host = regionStub(this.env.SF_ORG_HOST, storage, this.#regionOf(organization));
      await host.configureOrganization({
        handle: organization,
        address,
        storage,
        instance: storage,
        root: await this.trustRoot(),
      });
      const invited = await host.invite(input.adminEmail, ["admin"], null);
      this.ctx.storage.sql.exec(
        "INSERT INTO instance (address, organization, name, storage, created) VALUES (?, ?, ?, ?, ?)",
        address,
        organization,
        title,
        storage,
        Math.floor(now / 1000),
      );
      return {
        ok: true,
        instance: { name, title, address },
        invitation: { email: invited.email, token: invited.token, expires: invited.expires },
      } as const;
    });
    if (created.ok) await this.#firstApps(address, [...ESSENTIALS]);
    return created;
  }

  /** Erases one instance beside the main one: its apps, data and backups, and nothing else. */
  async removeInstance(address: string): Promise<boolean | "held"> {
    if (readPlace(address)?.instance == null) return false;
    const { sql } = this.ctx.storage;
    if (sql.exec("SELECT 1 FROM instance WHERE address = ?", address).toArray().length === 0)
      return false;
    if (await this.#holds(address)) return "held";
    // As an Organization: it stops answering first, and its row stays until all is erased.
    sql.exec("UPDATE instance SET deleting = 1 WHERE address = ?", address);
    await this.#domains().forget(address);
    await this.#org(address).destroy();
    sql.exec("DELETE FROM instance WHERE address = ?", address);
    sql.exec("DELETE FROM revocation_sent WHERE handle = ?", address);
    return true;
  }

  /** Whether something there is held (`setHold` of its Org Host): it cannot go meanwhile. */
  async #holds(address: string): Promise<boolean> {
    const { people, rows } = await this.#org(address).holds();
    return people.length + rows.length > 0;
  }

  /**
   * Deletes an Organization its owner names: it stops answering first, then everything it holds
   * is erased (apps, data, backups), in every instance. The handle is free again afterwards.
   */
  async remove(handle: string, owner: string): Promise<{ ok: boolean; held?: true }> {
    const found = this.#find(handle);
    if (found === null || found.owner !== owner) return { ok: false };
    const others = this.ctx.storage.sql
      .exec("SELECT address FROM instance WHERE organization = ?", handle)
      .toArray();
    for (const address of [handle, ...others.map((one) => String(one["address"]))])
      if (await this.#holds(address)) return { ok: false, held: true };
    // It stops answering now; if the erasing fails, the row stays, marked, for another try.
    this.ctx.storage.sql.exec("UPDATE organization SET deleting = 1 WHERE handle = ?", handle);
    for (const { address } of others) await this.removeInstance(String(address));
    await this.#domains().forget(handle);
    await this.#org(handle).destroy();
    this.#forget(handle);
    const publisher = organizationPublisher({ handle, owner });
    this.#developers().retire(publisher, new Date().toISOString());
    await this.#endApprovals(publisher, "account-closed");
    return { ok: true };
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
