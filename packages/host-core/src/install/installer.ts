/**
 * Installs, updates and rolls back an app's sealed bundles: the state machine of sf-install's
 * `Installer`, for Forgeron Cloud's Organization Host. It keeps no file: the caller stores the
 * state it hands back (one JSON value per app) and gives it a {@link InstallRuntime} that
 * migrates the app's data and switches its code.
 *
 * - A version is never older than the live one, except through a declared rollback (TUF).
 * - A version that asks for more access waits for an admin; the live one keeps serving.
 * - Migrations only extend those that ran; a declared destructive one waits for its
 *   confirmation. Going back over additions is a code switch that keeps every row (D-054);
 *   over a confirmed destructive one, it needs the restore point taken before it.
 * - Which migrations may run is the {@link MigrationRule}'s call: sf-install runs sf-migrate on
 *   the server; in Forgeron Cloud the build already ran it, and its seal says so.
 */
import type { ConnectorDeclaration } from "../connectors.ts";
import type { EnclaveRequest } from "../enclave.ts";
import type { DeclaredSettings } from "../settings.ts";
import type { RealtimeChannelRule } from "@stackforge/contracts/realtime";
import { compareSemver, type TrustEnvelope } from "@stackforge/contracts/trust";
import { migrationsDigest } from "@stackforge/contracts/deploy";
import {
  bridgeBreaks,
  type ConsumedBridge,
  type MailTrigger,
  type ProvidedBridges,
  type Compute,
  type GuestRules,
  type Webhook,
} from "@stackforge/contracts/manifest";

import {
  addedAccess,
  declaredDestructive,
  historyRules,
  objectOr,
  retainRules,
  parseRelease,
  type DeclaredResource,
  type Migration,
  type SecretDeclaration,
} from "./release.ts";
import { staleRefusal } from "./revocations.ts";
import {
  verifySeals,
  type Distribution,
  type InstallRefusal,
  type Publisher,
  type SealedRelease,
  type SealPolicy,
} from "./seal.ts";
import { fileLimits, type FileLimits } from "../files.ts";
import { outlineOf, type ManifestOutline } from "./outline.ts";
import type { HistoryRules } from "../history.ts";
import type { RetainRules } from "../retention.ts";
import type { CronJob } from "../state.ts";

/** How many versions are kept, the live one included, ready for a rollback. */
export const KEPT_RELEASES = 10;

/** One version of the app, as the server keeps it. */
export interface Release extends SealedRelease {
  appId: string;
  /** The developer whose device sealed it, proven by their Identity certificate. */
  publisher?: Publisher;
  migrations: Migration[];
  permissions: Record<string, unknown>;
  bridges: unknown;
  /**
   * The operations it opens to apps that call by themselves, by the name it publishes them under,
   * and the access level each runs with. Absent: none.
   */
  unattended?: Record<string, string>;
  /** The manifest's `access` (levels, profiles): what the Organization Host grants from. */
  access: unknown;
  resources: DeclaredResource[];
  /** The size and types of files the app declared (`resources.blob`); absent: none declared. */
  files?: FileLimits;
  crons: CronJob[];
  /** Absent in a version received before webhooks: none. */
  webhooks?: Record<string, Webhook>;
  /** The events that may leave as webhooks. Absent in a version received before them: none. */
  leaving?: string[];
  /** Absent in a version received before the triggers of mails: none. */
  mail?: Record<string, MailTrigger>;
  /** Who may become a guest of the app; absent, it has none. */
  guests?: GuestRules;
  /** The heavy work it asks for, by name; absent, it has none. */
  computes?: Record<string, Compute>;
  /** The secrets it declares, for the Vault's screens. Absent on versions kept from before. */
  secrets?: SecretDeclaration[];
  /** The connectors it declares, for the Administration. Absent on versions kept from before. */
  connectors?: ConnectorDeclaration[];
  /** Its Enclave fields (`data` of the manifest); absent, it has none. */
  enclave?: EnclaveRequest[];
  /** Its settings and flags; absent, it has none. */
  settings?: DeclaredSettings;
  /** The realtime channels (`resources.realtime`); absent in versions kept before M03. */
  realtime?: Record<string, RealtimeChannelRule>;
  receivedAt: string;
  /** The tables that keep a history; absent in a release installed before it existed. */
  history?: HistoryRules;
  /** How long the tables that say so keep their rows; absent when none does. */
  retain?: RetainRules;
  /** What people see of the app: its manifest's name, summary and icon (under assets/). */
  about?: { name: string; summary?: string; icon?: string };
  /** What the console shows of its manifest (pages, actions, views, events); absent before it did. */
  outline?: ManifestOutline;
  liveSince?: string;
  /** Taken just before the first migration this version brought. */
  restorePoint?: { before: string; takenAt: string; point: unknown };
  /** The migrations it brought that were confirmed destructive. */
  destructive: string[];
}

/** A version waiting for an admin because it asks for more access (C7, SF7007). */
export interface Pending {
  release: Release;
  added: string[];
  confirmed: string[];
  seq?: number;
}

export interface InstallState {
  current: Release | null;
  /** Older versions, newest first. */
  kept: Release[];
  pending: Pending | null;
  /** The migrations that ran on the data: after a rollback that kept the data, more than the
   * live version knows, and a newer version must still extend them. */
  applied: { name: string; digest: string }[];
  /** The last install package applied, by its position in the organization's queue. */
  lastSeq: number;
}

/** The name, summary and icon of a manifest's app section. */
function aboutOf(manifest: { app?: unknown }): NonNullable<Release["about"]> {
  const app = (manifest.app ?? {}) as {
    id?: string;
    name?: string;
    summary?: string;
    icon?: string;
  };
  return {
    name: app.name ?? app.id ?? "",
    ...(app.summary === undefined ? {} : { summary: app.summary }),
    ...(app.icon === undefined ? {} : { icon: app.icon }),
  };
}

/** The operations a manifest opens to apps that call by themselves, and the access of each. */
function unattendedOf(manifest: Record<string, unknown>): Pick<Release, "unattended"> {
  const { bridges, actions } = manifest as {
    bridges?: { provides?: ProvidedBridges };
    actions?: Record<string, { access?: string }>;
  };
  const open = Object.entries(bridges?.provides ?? {}).flatMap(([name, op]) => {
    const access = actions?.[op.action ?? ""]?.access;
    return op.unattended === true && access !== undefined ? [[name, access]] : [];
  });
  return open.length === 0
    ? {}
    : { unattended: Object.fromEntries(open) as Record<string, string> };
}

export const emptyInstallState = (): InstallState => ({
  current: null,
  kept: [],
  pending: null,
  applied: [],
  lastSeq: 0,
});

/** The server's side of the app while the installer works. */
export interface InstallRuntime {
  /** Its boxes for the heavy work of apps (`compute()`), and how long one may run; absent, none. */
  computes?: { seconds: number };
  /** A restore point of the app's data, as it is now. */
  restorePoint(): Promise<unknown>;
  /** Puts the app's data back as it was at `point`. */
  restore(point: unknown): Promise<void>;
  /**
   * Serves `release`: applies its migrations not applied yet and switches the code to it.
   * Throws a sentence for the person when a migration fails or the version cannot start.
   */
  serve(release: Release): Promise<string[]>;
  /**
   * The bridges the other installed apps consume (Bridges v1): a version that would break one
   * of them is refused. Absent, nothing is checked (a server with one app).
   */
  consumers?(): readonly { app: string; consumes: Record<string, ConsumedBridge> }[];
  /** What an admin gave to the settings that `next` would no longer count (`SettingStore.lost`). */
  lostSettings?(from: Release, next: Release): string[];
}

/** What an install package asks, beside the bundle (C7, `install-package`). */
export interface Update {
  seq?: number;
  /** The `migrations` digest the package announces; checked against the bundle when given. */
  migrations?: string;
  /** The admin who approved more access, when the package carries the approval. */
  approval?: string;
  /** The destructive migrations the developer confirmed. */
  confirmed?: string[];
  clearances?: TrustEnvelope[];
  /**
   * The account the deploy came from: the bundle must carry its seal, with an Identity
   * certificate that proves it (SF6004 otherwise).
   */
  publisher?: string;
}

export type Outcome =
  | { kind: "live"; release: Release; migrated: string[] }
  | { kind: "waiting-approval"; release: Release; added: string[] }
  | { kind: "already-live" }
  | { kind: "skipped" };

export interface HistoryEntry {
  at: string;
  action: string;
  version: string;
  [key: string]: unknown;
}

/**
 * Which new migrations may run: a refusal, or the ones declared destructive (they wait for a
 * confirmation).
 */
export type MigrationRule = (args: {
  ran: Migration[];
  pending: Migration[];
  sealedBy: string[];
  distribution: Distribution;
  /** The developer whose certificate the seal proved. */
  publisher: Publisher | null;
}) => InstallRefusal | { destructive: string[] };

/**
 * Forgeron Cloud's rule: the build (sf-analyze, sf-migrate) refused any migration that breaks
 * the rule of automatic updates before it sealed the version. So new migrations install only
 * with a build seal by one of `builders` (the release-ca authorities of the root), and those
 * marked destructive wait for their confirmation.
 *
 * Nothing checked the migrations of a version its developer sealed alone: those of a first
 * install run, on empty data; later, each one waits for a confirmation, as a destructive one.
 */
export const sealedBuildRule =
  (builders: readonly string[]): MigrationRule =>
  ({ ran, pending, sealedBy, publisher }) => {
    const built = sealedBy.some((id) => builders.includes(id));
    if (!built && publisher !== null)
      return { destructive: ran.length === 0 ? [] : pending.map((m) => m.name) };
    if (pending.length > 0 && !built)
      return {
        code: "SF7009",
        message:
          "This version brings migrations no Forgeron build checked: deploy it through Forgeron Cloud.",
      };
    return { destructive: pending.filter((m) => declaredDestructive(m.sql)).map((m) => m.name) };
  };

export class InstallError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: string[] = [],
  ) {
    super(`${code}: ${message}`);
  }
}

const fail = (code: string, message: string, details: string[] = []): never => {
  throw new InstallError(code, message, details);
};

const sameRef = (a: { name: string; digest: string }, b: { name: string; digest: string }) =>
  a.name === b.name && a.digest === b.digest;

/** The migrations `next` adds to `base`, when it keeps every one of `base`, in order. */
function extend(base: InstallState["applied"], next: Migration[]): Migration[] {
  base.forEach((old, i) => {
    const now = next[i];
    if (now && sameRef(now, old)) return;
    if (now?.name === old.name)
      fail(
        "SF7009",
        `The migration ${old.name} changed after it ran: write a new migration instead.`,
      );
    fail(
      "SF7009",
      `The migration ${old.name} ran on this server but is missing from the new version.`,
    );
  });
  return next.slice(base.length);
}

/** The versions of one app on a server. */
export class Installer {
  readonly history: HistoryEntry[] = [];

  constructor(
    readonly state: InstallState,
    private readonly runtime: InstallRuntime,
    private readonly rule: MigrationRule,
  ) {}

  #log(at: string, action: string, version: string, extra: Record<string, unknown> = {}) {
    const entry: HistoryEntry = { at, action, version };
    for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null) entry[k] = v;
    this.history.push(entry);
  }

  /** Receives a sealed bundle and installs it, or keeps it waiting for an admin. */
  async receive(
    files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
    update: Update,
    policy: SealPolicy,
    now: string,
  ): Promise<Outcome> {
    const s = this.state;
    if (update.seq !== undefined && update.seq <= s.lastSeq) return { kind: "skipped" };
    const parsed = await parseRelease(files);
    if (!parsed.ok) return fail(parsed.code, parsed.message);
    const p = parsed.release;
    const sealed = await verifySeals(
      p.digest,
      files.get("signature.json") ?? null,
      { appId: p.appId, version: p.version, permissions: Object.keys(p.permissions) },
      update.clearances ?? [],
      policy,
      now,
    );
    if (!sealed.ok) return fail(sealed.code, sealed.message);
    const { computes } = objectOr(p.manifest.resources);
    if (computes !== undefined) {
      const most = this.runtime.computes?.seconds;
      if (most === undefined)
        return fail(
          "SF7009",
          "This app runs heavy work apart (compute()), which Forgeron Cloud does not do yet: a server of your own does.",
        );
      for (const [name, declared] of Object.entries(objectOr(computes)))
        if (Number(objectOr(declared).timeoutSeconds) > most)
          fail(
            "SF7009",
            `The compute \`${name}\` may take more than ${most / 60} minutes, the most on Forgeron Cloud: lower its \`timeout\`.`,
          );
    }
    if (update.publisher !== undefined && sealed.publisher?.account !== update.publisher)
      fail(
        "SF6004",
        "The seal of the developer who deploys is missing, or their certificate expired.",
      );
    if (
      update.migrations !== undefined &&
      update.migrations !== (await migrationsDigest(p.migrations))
    )
      fail("SF7009", "The migrations of the bundle are not the ones the package announced.");
    if (s.current) {
      if (s.current.digest === p.digest) {
        s.lastSeq = update.seq ?? s.lastSeq;
        return { kind: "already-live" };
      }
      if (s.current.appId !== p.appId)
        fail("SF7009", `This place runs ${s.current.appId}; ${p.appId} is another app.`);
      if (compareSemver(p.version, s.current.version) <= 0)
        fail(
          "SF7009",
          `${p.version} is not newer than the live ${s.current.version}: going back is a rollback.`,
        );
    }
    const consumers = this.runtime.consumers?.() ?? [];
    if (consumers.length > 0) {
      const provides = (p.bridges as { provides?: ProvidedBridges } | null)?.provides ?? {};
      const broken = bridgeBreaks(p.appId, provides, consumers);
      if (broken.length > 0)
        fail(
          "SF7009",
          `${p.version} changes bridges that installed apps call: update them first, or publish the change under a new major version.`,
          broken.map((b) => `${b.app} (${b.name}): ${b.reason}`),
        );
    }
    const pending = extend(s.applied, p.migrations);
    const ruled = this.rule({
      ran: p.migrations.slice(0, p.migrations.length - pending.length),
      pending,
      sealedBy: sealed.sealedBy,
      distribution: sealed.distribution,
      publisher: sealed.publisher,
    });
    if ("code" in ruled) return fail(ruled.code, ruled.message);
    const confirmed = update.confirmed ?? [];
    const unconfirmed = ruled.destructive.filter((m) => !confirmed.includes(m));
    if (unconfirmed.length > 0)
      fail("SF7006", "A destructive migration needs your confirmation.", unconfirmed);
    const retain = retainRules(p.manifest);
    const release: Release = {
      digest: p.digest,
      appId: p.appId,
      version: p.version,
      distribution: sealed.distribution,
      sealedBy: sealed.sealedBy,
      ...(sealed.developer === undefined ? {} : { developer: sealed.developer }),
      trustLevel: sealed.level,
      ...(sealed.levelNote === null ? {} : { trustNote: sealed.levelNote }),
      relies: sealed.relies,
      ...(sealed.publisher === null ? {} : { publisher: sealed.publisher }),
      ...(sealed.partner === null ? {} : { partner: sealed.partner }),
      expiresAt: sealed.expiresAt,
      ...(sealed.builtAt === undefined ? {} : { builtAt: sealed.builtAt }),
      migrations: p.migrations,
      permissions: p.permissions,
      bridges: p.bridges,
      ...unattendedOf(p.manifest),
      access: p.manifest.access ?? null,
      resources: p.resources,
      ...(fileLimits(p.manifest) === null ? {} : { files: fileLimits(p.manifest) as FileLimits }),
      realtime: p.realtime,
      crons: p.crons,
      webhooks: p.webhooks,
      leaving: p.leaving,
      mail: p.mail,
      ...(p.guests === undefined ? {} : { guests: p.guests }),
      ...(p.computes === undefined ? {} : { computes: p.computes }),
      ...(p.enclave === undefined ? {} : { enclave: p.enclave }),
      ...(p.settings === undefined ? {} : { settings: p.settings }),
      secrets: p.secrets,
      ...(p.connectors.length === 0 ? {} : { connectors: p.connectors }),
      receivedAt: now,
      history: historyRules(p.manifest),
      ...(Object.keys(retain).length === 0 ? {} : { retain }),
      about: aboutOf(p.manifest),
      outline: outlineOf(p.manifest),
      destructive: ruled.destructive,
    };
    // The first install of an app is approved when the admin installs it.
    // What an admin gave to a setting and the version no longer takes is theirs to decide too.
    const added = s.current
      ? [
          ...addedAccess(s.current, release),
          ...(this.runtime.lostSettings?.(s.current, release) ?? []),
        ]
      : [];
    if (added.length > 0 && update.approval === undefined) {
      if (s.pending)
        this.#log(now, "superseded", s.pending.release.version, {
          digest: s.pending.release.digest,
        });
      s.pending = {
        release,
        added,
        confirmed,
        ...(update.seq === undefined ? {} : { seq: update.seq }),
      };
      s.lastSeq = update.seq ?? s.lastSeq;
      this.#log(now, "waiting-approval", release.version, { digest: release.digest, added });
      return { kind: "waiting-approval", release, added };
    }
    const outcome = await this.#activate(release, now, update.approval);
    s.lastSeq = update.seq ?? s.lastSeq;
    return outcome;
  }

  /**
   * An admin approves the version waiting for more access: it installs now, unless something it
   * stands on was revoked, or it expired, while it waited.
   */
  async approve(by: string, policy: SealPolicy, now: string): Promise<Outcome> {
    const pending = this.state.pending ?? fail("SF7009", "No version is waiting for an approval.");
    const stale = staleRefusal(pending.release, policy, now);
    if (stale) fail(stale.code, stale.message);
    const outcome = await this.#activate(pending.release, now, by);
    this.state.pending = null;
    return outcome;
  }

  /** An admin refuses the version waiting for more access: it is dropped. */
  decline(by: string, now: string): void {
    const pending = this.state.pending ?? fail("SF7009", "No version is waiting for an approval.");
    this.state.pending = null;
    this.#log(now, "declined", pending.release.version, { by });
  }

  /**
   * Goes back to a kept version (by version or digest). If it expects an older schema over a
   * destructive migration, only `before-migration` goes, by restoring the point taken before the
   * first migration it lacks (SF7008 otherwise). Never to a version that was revoked (SF6005).
   */
  async rollback(
    to: string,
    restore: "code-only" | "before-migration",
    policy: SealPolicy,
    now: string,
  ): Promise<Outcome> {
    const s = this.state;
    const current = s.current ?? fail("SF7009", "No version is live: nothing to roll back.");
    const position = s.kept.findIndex((r) => r.version === to || r.digest === to);
    const target =
      s.kept[position] ?? fail("SF7009", `The server does not keep the version ${to}.`);
    const stale = staleRefusal(target, policy, now);
    if (stale) fail(stale.code, stale.message);
    const prefix = s.applied.slice(0, target.migrations.length);
    if (
      prefix.length !== target.migrations.length ||
      !prefix.every((m, i) => sameRef(m, target.migrations[i]!))
    )
      fail(
        "SF7009",
        `${target.version} expects migrations the live data never had: it cannot come back.`,
      );
    const lost = s.applied.slice(target.migrations.length);
    const everyone = [current, ...s.kept];
    const destructive = lost
      .filter((m) => everyone.some((r) => r.destructive.includes(m.name)))
      .map((m) => m.name);
    const restoreWanted = restore === "before-migration" && lost.length > 0;
    if (!restoreWanted && destructive.length > 0)
      fail(
        "SF7008",
        `${target.version} cannot run on what a destructive migration left: going back needs the data from before it, and what was written since is lost. Ask again with restore before-migration.`,
        destructive.map((m) => `undoes ${m}`),
      );
    let point: unknown;
    if (restoreWanted) {
      const first = lost[0]!.name;
      const owner =
        everyone.find((r) => r.restorePoint?.before === first) ??
        fail("SF7009", `No restore point from before ${first} is kept.`);
      point = owner.restorePoint?.point;
    }
    try {
      if (restoreWanted) await this.runtime.restore(point);
      await this.runtime.serve(target);
    } catch (error) {
      // The data may already be the older one: serve the version that matches it best.
      await this.runtime.serve(restoreWanted ? target : current).catch(() => []);
      this.#log(now, "rollback-failed", target.version, { error: String(error) });
      return fail("SF7009", `${target.version} could not start.`, [String(error)]);
    }
    const live: Release = { ...target, liveSince: now };
    if (restoreWanted) s.applied = target.migrations.map(({ name, digest }) => ({ name, digest }));
    s.kept.splice(position, 1);
    s.kept.unshift(current);
    s.current = live;
    this.#log(now, "rollback", live.version, { digest: live.digest, restored: restoreWanted });
    return { kind: "live", release: live, migrated: [] };
  }

  async #activate(release: Release, now: string, approvedBy?: string): Promise<Outcome> {
    const s = this.state;
    const firstNew = release.migrations[s.applied.length];
    const next: Release = { ...release };
    if (firstNew) {
      const point = await this.runtime.restorePoint();
      next.restorePoint = { before: firstNew.name, takenAt: now, point };
    }
    let migrated: string[];
    try {
      migrated = await this.runtime.serve(next);
    } catch (error) {
      if (next.restorePoint) await this.runtime.restore(next.restorePoint.point);
      if (s.current) await this.runtime.serve(s.current).catch(() => []);
      this.#log(now, "failed", next.version, { digest: next.digest, error: String(error) });
      return fail(
        "SF7009",
        `${next.version} failed to install; the previous version still serves.`,
        [String(error)],
      );
    }
    next.liveSince = now;
    if (s.current) s.kept.unshift(s.current);
    s.kept = s.kept.slice(0, KEPT_RELEASES - 1);
    s.applied = next.migrations.map(({ name, digest }) => ({ name, digest }));
    s.current = next;
    if (s.pending?.release.digest === next.digest) s.pending = null;
    this.#log(now, "live", next.version, { digest: next.digest, migrated, approvedBy });
    return { kind: "live", release: next, migrated };
  }
}
