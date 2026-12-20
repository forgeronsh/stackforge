/**
 * Forgeron Cloud's control plane (P2-18): the list of Organizations, who owns each, and the
 * steps that create and delete one. Creating an Organization sets up its Org Host (its handle,
 * what it trusts, its nightly backup) and invites its first admin; its addresses answer at once.
 * Deleting one erases its Org Host, apps, data and backups, and its addresses answer 404.
 *
 * One object for the whole platform in phase 2; the list moves to a database when it grows.
 */
import { regionStub } from "./jurisdiction.ts";
import { DEFAULT_REGION, REGIONS, parseRegion, type Region } from "./region.tsx";
import { DurableObject } from "cloudflare:workers";
import type { TrustEnvelope, TrustRoot } from "@stackforge/contracts/trust";

import { NAME } from "./address.ts";
import { r2BackupStore, type BackupStore } from "./backup.ts";
import type { BuildObject } from "./builds.ts";
import type { StoredIcon } from "./icon.ts";
import { systemKey, type OrgBindings, type OrgHostObject } from "./org.ts";
import type SealService from "./seal-worker.ts";

/** The bindings of the control plane. */
export interface ControlBindings extends OrgBindings {
  SF_ORG_HOST: DurableObjectNamespace<OrgHostObject>;
  /** The trust root every new Organization starts from (`stackforge.trust-root/1`, JSON). */
  SF_TRUST_ROOT: string;
  /**
   * Forgeron's public authorities added since SF_TRUST_ROOT was made (the build seal's
   * release-ca, the review key of Clearances), a JSON array: they join every new Organization's
   * root, and `reconcile` adds them to the older ones. Public keys only, so a plain variable.
   */
  SF_AUTHORITIES?: string;
  /** The Builds service and the Seal Worker, which build and seal the system apps. */
  SF_BUILD?: DurableObjectNamespace<BuildObject>;
  SF_SEAL?: Service<SealService>;
  /** Where the system apps' sealed files are kept. */
  SF_BLOB_BUCKET?: R2Bucket;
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
 * and an admin can remove them. `ESSENTIALS` are the ones offered ticked at creation.
 */
const BASE_APPS = ["forgeron.tasks"] as const;
const ESSENTIALS: readonly string[] = ["forgeron.tasks"];

/** What the Marketplace shows of a base app, read from its sealed manifest at release. */
interface About {
  name: string;
  summary: string;
  permissions: { permission: string; level: string | null; why: string | null }[];
}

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
};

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
  "help",
  "font",
  "hub",
  "icons",
  "login",
  "mail",
  "mcp",
  "sign-in",
  "stackforge",
  "status",
  "support",
  "ui",
  "www",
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

  /** The trust root a new Organization starts from: SF_TRUST_ROOT and the authorities since. */
  trustRoot(): TrustRoot {
    const root = JSON.parse(this.env.SF_TRUST_ROOT) as TrustRoot;
    const known = new Set(root.authorities.map((a) => a.id));
    const extra = this.#extraAuthorities().filter((a) => !known.has(a.id));
    return { ...root, authorities: [...root.authorities, ...extra] };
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
    // A base app is installed where an admin asks, never by the release.
    if ((SYSTEM_APPS as readonly string[]).includes(release.app)) await this.reconcile();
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

  /**
   * Brings one Organization up to date: Forgeron's newer authorities in its trust root, and
   * each system app at its released version. Never removes or downgrades anything.
   */
  async reconcileOrganization(handle: string): Promise<Reconciled> {
    const org = this.#org(handle);
    const trusted = await org.trustForgeronAuthorities(this.#extraAuthorities());
    const apps: Reconciled["apps"] = [];
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT app, digest, paths, clearances FROM system_app WHERE kind = 'system' ORDER BY app",
      )
      .toArray();
    for (const row of rows) {
      const app = String(row.app);
      const digest = String(row.digest);
      const state = (await org.installState(app)) as { current: { digest: string } | null } | null;
      try {
        if (state?.current?.digest === digest) {
          // Installed before pages were kept: they are kept now.
          if (!(await org.assetsKept(digest)))
            await org.keepStoredAssets(digest, JSON.parse(String(row.paths)) as string[]);
          apps.push({ app, outcome: "already-live" });
          continue;
        }
        const clearances = JSON.parse(String(row.clearances)) as TrustEnvelope[];
        const result = await org.installStored(digest, JSON.parse(String(row.paths)) as string[], {
          approval: "forgeron",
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
    const handles = this.ctx.storage.sql
      .exec("SELECT handle FROM organization WHERE deleting = 0 ORDER BY handle")
      .toArray()
      .map((r) => String(r.handle));
    const done: Reconciled[] = [];
    for (const handle of handles) done.push(await this.reconcileOrganization(handle));
    return done;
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
      this.ctx.storage.sql.exec("DELETE FROM organization WHERE handle = ?", handle);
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

  /** An Organization's name and owner, for the operator. */
  describe(handle: string): { name: string; owner: string } | null {
    const found = this.#find(handle);
    return found === null ? null : { name: found.name, owner: found.owner };
  }

  #org(handle: string, region?: Region): DurableObjectStub<OrgHostObject> {
    return regionStub(this.env.SF_ORG_HOST, handle, region ?? this.#regionOf(handle));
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

  /** Whether an Organization answers at `handle`: the front door asks before anything else. */
  exists(handle: string): boolean {
    const row = Array.from(
      this.ctx.storage.sql.exec("SELECT deleting FROM organization WHERE handle = ?", handle).raw(),
    )[0];
    return row !== undefined && Number(row[0]) === 0;
  }

  /** The name of the Organization at `handle`, while it answers; `null` otherwise. */
  nameOf(handle: string): string | null {
    return this.exists(handle) ? (this.#find(handle)?.name ?? null) : null;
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
      await org.configureOrganization({ handle, root: this.trustRoot() });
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
    if (created.ok) {
      const handle = created.organization.handle;
      await this.reconcileOrganization(handle).catch((error: unknown) =>
        console.error(JSON.stringify({ reconcile: handle, error: String(error) })),
      );
      // The base apps ticked at creation: the ones released only, the others wait in the Marketplace.
      const wanted = input.apps ?? [...ESSENTIALS];
      const released = new Set(this.marketplace().map((a) => a.app_id));
      for (const app of wanted.filter((a) => released.has(a)))
        await this.installBaseApp(handle, app).catch((error: unknown) =>
          console.error(JSON.stringify({ install: app, handle, error: String(error) })),
        );
    }
    return created;
  }

  /**
   * Deletes an Organization its owner names: it stops answering first, then everything it holds
   * is erased (apps, data, backups). The handle is free again afterwards.
   */
  async remove(handle: string, owner: string): Promise<{ ok: boolean }> {
    const found = this.#find(handle);
    if (found === null || found.owner !== owner) return { ok: false };
    // It stops answering now; if the erasing fails, the row stays, marked, for another try.
    this.ctx.storage.sql.exec("UPDATE organization SET deleting = 1 WHERE handle = ?", handle);
    await this.#org(handle).destroy();
    this.ctx.storage.sql.exec("DELETE FROM organization WHERE handle = ?", handle);
    return { ok: true };
  }
}
