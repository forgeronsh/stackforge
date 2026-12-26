/**
 * The server side of the Administration ops (`admin.*`, P2-14) on Forgeron Cloud: the Org Host
 * answers them for the person of the ticket, as the Local Runtime's sf-serve does and the
 * in-memory Organization of @stackforge/testing does. The App Host of Administration checked the
 * system permission, the integrity and the person; here that person's own platform permissions
 * decide, then the Org Host acts.
 *
 * An app is named by its address (`tasks` for `tasks-moreau.<domain>`), as the local server names
 * it by its label.
 */
import {
  MetricsFilter,
  RunFilter,
  type AuditEvent,
  type ErrorGroup,
  type MetricsView,
  type RunDetail,
  type RunPage,
  type QuotaName,
  type QuotaView,
  type OpResult,
} from "@stackforge/contracts/host-api";
import type { SettingChange } from "@stackforge/contracts/settings";
import {
  newestFirst,
  type AiBook,
  ADMIN_TEAM,
  AppAccess,
  type Accounts,
  adminOpPermission,
  isAccountsOp,
  isMarketplaceOp,
  isOpenMarketplaceOp,
  marketplaceOp,
  missingToGrant,
  parseSubject,
  type Grant,
  type Grants,
  type MarketplaceStore,
} from "@stackforge/host-core";
import { revocationsStale, revokedSet, type Revocations } from "@stackforge/contracts/trust";
import {
  revocationOf,
  shownLevel,
  type HistoryEntry,
  type InstallState,
  type Release,
  type SecretDeclaration,
} from "@stackforge/host-core/install";

/** A person of the directory, as the Org Host lists them. */
interface PersonRow {
  id: string;
  kind: "member" | "guest";
  email: string;
  name: string | null;
  disabled: boolean;
  teams: string[];
}

/** How an install step ended, as far as Administration reads it. */
type InstallResult =
  | { ok: true; version?: string }
  | { ok: false; code: string; message: string; details?: string[] };

/** What an Administration op answers: a value, or a refusal the host turns into an error. */
export type AdminReply =
  | { ok: true; value: unknown }
  | {
      ok: false;
      kind: "permission_denied" | "precondition_failed" | "unknown_op";
      message: string;
    };

/** What the ops need of an Organization. */
/** An address the apps of an Organization no longer write to. */
export interface BlockedAddress {
  email: string;
  why: "bounced" | "complained";
  /** What the recipient's server or the provider said. */
  reason: string | null;
  /** The app whose mail came back. */
  app: string;
  at: number;
}

export interface AdminOrg {
  platformPermissions(person: string): string[];
  teamPlatformPermissions(team: string): string[];
  people(): PersonRow[];
  person(id: string): PersonRow | null;
  teams(): { id: string; name: string; builtIn: boolean }[];
  putTeam(id: string, name: string): void;
  deleteTeam(id: string): void;
  endSessionsOf(person: string): void;
  revokeInvitation(id: string): void;
  /** When each person last used a session, in seconds. */
  lastSeen(): Map<string, number>;
  passkeyCounts(): Map<string, number>;
  /** The Forgeron account linked to each person who has one. */
  accountLinks(): Record<string, string>;
  signInMethods(): { forgeron: boolean; company: { name: string; only: boolean } | null };
  setSignInMethod(method: "forgeron", on: boolean): void;
  mcpConnections(): {
    id: string;
    person: string;
    clientName: string;
    created: number;
    used: number;
  }[];
  revokeMcpConnection(id: string, by: string): void;
  addToTeam(person: string, team: string): void;
  removeFromTeam(person: string, team: string): void;
  setActive(person: string, active: boolean): void;
  invite(
    email: string,
    teams: string[],
    invitedBy: string | null,
  ): { id: string; token: string; email: string; expires: number };
  waitingInvitations(): {
    id: string;
    email: string;
    teams: string[];
    invitedBy: string | null;
    expires: number;
  }[];
  memberByEmail(email: string): { id: string } | null;
  apps(): { app: string; slug: string; version: string | null; pending: boolean }[];
  /** `until`: when a grant ends by itself (seconds), for those that do. */
  appAccess(
    app: string,
  ): { access: unknown; grants: Grants; until: Partial<Record<string, number>> } | null;
  setGrant(app: string, subject: string, grant: Grant | null, until?: number): void;
  onlyTrusted(): boolean;
  setOnlyTrusted(value: boolean): void;
  officialBuildsOnly(): boolean;
  setOfficialBuildsOnly(value: boolean): void;
  isolation(): { on: boolean; allow: string[] };
  setIsolation(value: { on: boolean; allow: string[] }): void;
  /** Reads Forgeron's revocation list again, when it can be reached. */
  refreshRevocations(): Promise<void>;
  installState(app: string): InstallState | null;
  installHistory(app: string): HistoryEntry[];
  /** Forgeron's revocation list, `null` before the first one. */
  revocations(): Revocations | null;
  approveInstall(app: string, by: string): Promise<InstallResult>;
  declineInstall(app: string, by: string): Promise<InstallResult>;
  rollbackInstall(
    app: string,
    to: string,
    restore: "code-only" | "before-migration",
  ): Promise<InstallResult>;
  /** Mails the link of an invitation to the invited address. */
  sendInvitation(invitation: {
    email: string;
    token: string;
    by: string;
    teams: string[];
  }): Promise<void>;
  /** The audit of every app of the Organization, in no order. */
  auditOfApps(): Promise<AuditEvent[]>;
  /** What an app logged and how it runs, read in its App Host. */
  telemetryOf(app: string): AppTelemetry;
  /** What an app may use, read and set in its App Host. */
  quotasOf(app: string): AppQuotas;
  embedsOf(app: string): AppEmbeds;
  /** The addresses the apps no longer write to. */
  blockedAddresses(search: string, limit: number): BlockedAddress[];
  unblockMail(email: string): boolean;
  /** The Marketplace of the Organization: Forgeron's apps, who asked, the install. */
  marketplace(): MarketplaceStore;
  /** Whether `person` is an active person of the Organization (anyone may ask for an app). */
  isActive(person: string): boolean;
  /** The secrets the live version of an app declares (the Vault). */
  secretDeclarations(app: string): SecretDeclaration[];
  /** The app's own secrets that have a value: when (seconds) and by whom. */
  secretsSet(app: string): Map<string, { updated: number; by: string }>;
  setSecret(app: string, name: string, value: string, by: string): Promise<number>;
  deleteSecret(app: string, name: string): boolean;
  /** The settings and flags of an app; null: there is no such app. */
  settings(app: string): OpResult<"admin.settings.list"> | null;
  changeSetting(
    app: string,
    change: SettingChange,
    by: string,
  ): Promise<{ changed: boolean } | { refused: string }>;
  /** The accounts and the clients the apps act with. */
  accounts(): Accounts;
  /** The Organization's AI; `by` is noted on the keys it writes. */
  ai(by: string): AiBook;
}

/** The App Host's own answers (`logs`, `metrics`, `errors`). */
export interface AppTelemetry {
  logs(filter: RunFilter): Promise<RunPage>;
  logOf(run: string): Promise<RunDetail | null>;
  metrics(filter: MetricsFilter): Promise<MetricsView>;
  errors(): Promise<ErrorGroup[]>;
}

/** The App Host's own answers on the quotas of its app. */
export interface AppQuotas {
  quotas(): Promise<QuotaView[]>;
  /** Refused with a message: over the platform's ceiling, or an app that is never limited. */
  setQuota(
    name: QuotaName,
    limit: number | null,
  ): Promise<{ ok: true; quota: QuotaView } | { ok: false; message: string }>;
}

/** The App Host's own answers on the sites that may show its app in a frame. */
export interface AppEmbeds {
  embeds(): Promise<string[]>;
  /** `null` while no app is installed there. */
  setEmbeds(sites: string[]): Promise<string[] | null>;
}

/** The ops that read what an app did, for Administration and for the CLI. */
export type TelemetryOp =
  | "admin.logs.search"
  | "admin.logs.run"
  | "admin.metrics.get"
  | "admin.errors.list";

/** Answers one of them on the App Host of the app; the caller already checked who asks. */
export async function telemetryOp(
  of: AppTelemetry,
  op: TelemetryOp,
  input: Record<string, unknown>,
): Promise<unknown> {
  const { app: _app, ...args } = input;
  switch (op) {
    case "admin.logs.search":
      return of.logs(RunFilter.parse(args));
    case "admin.logs.run":
      return { detail: await of.logOf(String(args.run)) };
    case "admin.metrics.get":
      return of.metrics(MetricsFilter.parse(args));
    case "admin.errors.list":
      return { errors: await of.errors() };
  }
}

const refuse = (message: string): AdminReply => ({
  ok: false,
  kind: "precondition_failed",
  message,
});

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

/** The message of an error the Org Host threw with a `code: sentence` message. */
const sentence = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  const at = text.indexOf(": ");
  const body = at > 0 && at < 24 ? text.slice(at + 2) : text;
  return body.charAt(0).toUpperCase() + body.slice(1);
};

/** What was revoked under `release`, and why; `null` when nothing was. */
const revoked = (release: Release, list: Revocations | null) => {
  const gone = revocationOf(release, list?.entries ?? []);
  if (gone === null) return null;
  const { kind, subject, reason, revokedAt } = gone;
  return { kind, subject, reason, at: revokedAt };
};

const trustPolicy = (org: AdminOrg) => ({
  only_trusted: org.onlyTrusted(),
  official_builds_only: org.officialBuildsOnly(),
  isolation: org.isolation(),
});

/** Every installed version against the revocation list held now. */
const trustCheck = (org: AdminOrg) => {
  const list = org.revocations();
  return {
    sequence: list?.sequence ?? 0,
    issued_at: list?.issuedAt ?? null,
    next_update: list?.nextUpdate ?? null,
    stale: list !== null && revocationsStale(list, new Date().toISOString()),
    versions: org.apps().flatMap(({ app }) => {
      const state = org.installState(app);
      if (state === null) return [];
      const one = (release: Release, at: "live" | "kept" | "waiting") => ({
        app,
        version: release.version,
        digest: release.digest,
        state: at,
        revoked: revoked(release, list),
      });
      return [
        ...(state.current === null ? [] : [one(state.current, "live")]),
        ...state.kept.map((r) => one(r, "kept")),
        ...(state.pending === null ? [] : [one(state.pending.release, "waiting")]),
      ];
    }),
  };
};

/** A version as an admin sees it now: its level, and what was revoked under it since. */
const version = (release: Release, live: boolean, list: Revocations | null) => {
  const { level, note } = shownLevel(
    release,
    list === null ? new Set() : revokedSet(list),
    new Date().toISOString(),
  );
  const gone = revoked(release, list);
  return {
    version: release.version,
    digest: release.digest,
    received_at: release.receivedAt,
    live_since: live ? (release.liveSince ?? release.receivedAt) : null,
    sealed_by: release.sealedBy,
    distribution: release.distribution,
    trust_level: level,
    ...(note === null ? {} : { trust_note: note }),
    ...(gone === null
      ? {}
      : {
          revoked: gone,
        }),
  };
};

type Permissions = Record<string, { level?: string; why?: string; targets?: string[] }>;

/** What each permission of `next` is, against `live`: new, widened (more targets) or the same. */
function permissionChanges(live: Permissions = {}, next: Permissions = {}) {
  return Object.entries(next)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([permission, p]) => {
      const before = live[permission];
      const widened =
        before !== undefined && (p.targets ?? []).some((t) => !(before.targets ?? []).includes(t));
      return {
        permission,
        level: p.level ?? null,
        why: p.why ?? null,
        change: before === undefined ? "new" : widened ? "widened" : "same",
      } as const;
    });
}

/**
 * Answers one op as `by`, who must hold its platform permission. `caller` is the app whose host
 * asks: an app cannot switch its own version from its own call.
 */
export async function adminOp(
  org: AdminOrg,
  op: string,
  input: unknown,
  by: string,
  caller: string,
): Promise<AdminReply> {
  const needed = adminOpPermission(op);
  if (needed === undefined)
    return { ok: false, kind: "unknown_op", message: "Not an Administration op." };
  const held = org.platformPermissions(by);
  if (!(isOpenMarketplaceOp(op) && org.isActive(by)) && !held.includes(needed)) {
    return {
      ok: false,
      kind: "permission_denied",
      message: `You need the permission \`${needed}\` for this.`,
    };
  }
  const args = (input ?? {}) as Record<string, any>;
  try {
    if (isMarketplaceOp(op))
      return await marketplaceOp(
        org.marketplace(),
        op,
        args,
        by,
        held.includes("marketplace.write"),
      );
    return await run(org, op, args, by, caller);
  } catch (error) {
    return refuse(sentence(error));
  }
}

const ok = (value: unknown): AdminReply => ({ ok: true, value });

/** A person may give a team only what they hold themselves (no escalation). */
const escalation = (org: AdminOrg, by: string, teams: string[]): string | null => {
  const held = org.platformPermissions(by);
  const missing = missingToGrant(
    held,
    teams.flatMap((team) => org.teamPlatformPermissions(team)),
  );
  return missing.length > 0
    ? `You cannot give what you do not hold yourself: ${missing.join(", ")}.`
    : null;
};

const signInOf = (org: AdminOrg): OpResult<"admin.sign_in.get"> => {
  const { forgeron, company } = org.signInMethods();
  return { forgeron, company: company && { name: company.name, required: company.only } };
};

/** Whether `person` is the only active person of the admin team. */
const lastAdmin = (org: AdminOrg, person: string): boolean => {
  const admins = org.people().filter((p) => !p.disabled && p.teams.includes(ADMIN_TEAM));
  return admins.length === 1 && admins[0]?.id === person;
};

const NEEDS_ADMIN = "The Organization needs at least one admin.";

/** Invites `email` into `teams` as `by`, and mails the link. */
async function invite(
  org: AdminOrg,
  email: string,
  teams: string[],
  by: string,
): Promise<AdminReply> {
  const blocked = escalation(org, by, teams);
  if (blocked !== null) return { ok: false, kind: "permission_denied", message: blocked };
  const invited = org.invite(email, teams, by);
  await org.sendInvitation({ email: invited.email, token: invited.token, by, teams });
  return ok({
    invitation: {
      id: invited.id,
      email: invited.email,
      teams,
      invited_by: by,
      expires_at: iso(invited.expires),
    },
  });
}

/** The installed app at an address, as the row the Org Host keeps. */
function find(org: AdminOrg, slug: unknown) {
  const row = org.apps().find((a) => a.slug === slug);
  return row ?? null;
}

async function run(
  org: AdminOrg,
  op: string,
  args: Record<string, any>,
  by: string,
  caller: string,
): Promise<AdminReply> {
  if (isAccountsOp(op)) {
    const row = args.app === undefined ? null : find(org, args.app);
    if (args.app !== undefined && row === null) return refuse(`No app ${args.app} here.`);
    const done = await org.accounts().admin(op, row?.app ?? "", args, by);
    return done.ok ? ok(done.value) : refuse(done.why);
  }
  switch (op) {
    case "admin.members.list": {
      const [seen, passkeys, links] = [org.lastSeen(), org.passkeyCounts(), org.accountLinks()];
      return ok({
        people: org.people().map((p) => ({
          id: p.id,
          email: p.email,
          name: p.name,
          kind: p.kind,
          teams: p.teams,
          disabled: p.disabled,
          last_seen_at: seen.has(p.id) ? iso(seen.get(p.id) ?? 0) : null,
          linked: p.id in links,
          passkeys: passkeys.get(p.id) ?? 0,
        })),
        invitations: org.waitingInvitations().map((i) => ({
          id: i.id,
          email: i.email,
          teams: i.teams,
          invited_by: i.invitedBy,
          expires_at: iso(i.expires),
        })),
      });
    }
    case "admin.members.invite": {
      const email = String(args.email).trim().toLowerCase();
      if (!/^[^\s@]{1,64}@[^\s@]{1,255}$/.test(email))
        return refuse(`\`${email}\` is not a mail address.`);
      if (org.memberByEmail(email) !== null) return refuse(`${email} is already a person here.`);
      return invite(org, email, args.teams as string[], by);
    }
    case "admin.members.cancel_invitation":
    case "admin.members.renew_invitation": {
      const waiting = org.waitingInvitations().find((i) => i.id === args.invitation);
      if (waiting === undefined) return refuse("This invitation no longer waits for an answer.");
      if (op === "admin.members.cancel_invitation") {
        org.revokeInvitation(waiting.id);
        return ok({});
      }
      // A team deleted since the first invitation is left out.
      const known = new Set(org.teams().map((t) => t.id));
      return invite(
        org,
        waiting.email,
        waiting.teams.filter((t) => known.has(t)),
        by,
      );
    }
    case "admin.members.sign_out":
      if (org.person(args.person) === null) return refuse(`No person ${args.person}.`);
      org.endSessionsOf(args.person);
      return ok({});
    case "admin.sign_in.get":
      return ok(signInOf(org));
    case "admin.sign_in.set":
      org.setSignInMethod("forgeron", args.forgeron === true);
      return ok(signInOf(org));
    case "admin.assistants.list":
      return ok({
        connections: org.mcpConnections().map((c) => ({
          id: c.id,
          person: c.person,
          client: c.clientName,
          created_at: iso(c.created),
          last_used_at: iso(c.used),
        })),
      });
    case "admin.assistants.disconnect":
      if (!org.mcpConnections().some((c) => c.id === args.connection))
        return refuse("This assistant is no longer connected.");
      org.revokeMcpConnection(args.connection, by);
      return ok({});
    case "admin.members.set_disabled": {
      if (org.person(args.person) === null) return refuse(`No person ${args.person}.`);
      if (args.person === by && args.disabled === true)
        return refuse("You cannot turn yourself off.");
      if (args.disabled === true && lastAdmin(org, args.person)) return refuse(NEEDS_ADMIN);
      org.setActive(args.person, args.disabled !== true);
      return ok({});
    }
    case "admin.teams.list": {
      const people = org.people();
      return ok({
        teams: org.teams().map((t) => ({
          id: t.id,
          name: t.name,
          people: people.filter((p) => p.teams.includes(t.id)).map((p) => p.id),
        })),
      });
    }
    case "admin.teams.put": {
      if (org.teams().find((t) => t.id === args.id)?.builtIn === true)
        return refuse(`The team \`${args.id}\` is built in: it cannot be renamed.`);
      org.putTeam(args.id, args.name);
      return ok({});
    }
    case "admin.teams.delete": {
      const team = org.teams().find((t) => t.id === args.id);
      if (team === undefined) return refuse(`No team ${args.id}.`);
      if (team.builtIn) return refuse(`The team \`${args.id}\` is built in: it stays.`);
      // Its rights go with it: only who holds them may take them away.
      const blocked = escalation(org, by, [args.id]);
      if (blocked !== null) return { ok: false, kind: "permission_denied", message: blocked };
      org.deleteTeam(args.id);
      return ok({});
    }
    case "admin.teams.set_member": {
      if (org.person(args.person) === null) return refuse(`No person ${args.person}.`);
      if (args.member === true) {
        const blocked = escalation(org, by, [args.team]);
        if (blocked !== null) return { ok: false, kind: "permission_denied", message: blocked };
        org.addToTeam(args.person, args.team);
      } else {
        if (args.team === ADMIN_TEAM && lastAdmin(org, args.person)) return refuse(NEEDS_ADMIN);
        org.removeFromTeam(args.person, args.team);
      }
      return ok({});
    }
    case "admin.apps.list":
      return ok({
        apps: org.apps().map((row) => {
          const found = org.appAccess(row.app);
          const access = AppAccess.fromManifest(found?.access);
          const declared = (
            (found?.access ?? {}) as { profiles?: Record<string, { label?: string }> }
          ).profiles;
          const state = org.installState(row.app);
          const grants = found?.grants ?? {};
          return {
            id: row.slug,
            app_id: row.app,
            name: state?.current?.about?.name ?? row.app,
            version: row.version ?? "0.0.0",
            levels: access.allLevels(),
            profiles: access.profiles.map(([name, p]) => ({
              name,
              label: declared?.[name]?.label ?? name,
              levels: p.grants,
              default: p.default,
            })),
            access: Object.entries(grants).map(([subject, grant]) => {
              const until = found?.until[subject];
              return { subject, grant, ...(until === undefined ? {} : { until: iso(until) }) };
            }),
            installed: true,
            waiting: row.pending,
          };
        }),
      });
    case "admin.apps.set_access": {
      const row = find(org, args.app);
      if (row === null) return refuse(`No app ${args.app} here.`);
      const subject = parseSubject(args.subject);
      if (subject === null) return refuse(`\`${args.subject}\` is not a subject.`);
      if (subject.startsWith("person:") && org.person(subject.slice(7)) === null)
        return refuse(`No person ${subject.slice(7)}.`);
      const until =
        args.until === undefined ? undefined : Math.floor(Date.parse(args.until) / 1000);
      if (until !== undefined && until * 1000 <= Date.now())
        return refuse("The access would end in the past.");
      const grant = args.grant as Grant;
      const found = org.appAccess(row.app);
      if (
        grant.kind === "profile" &&
        !AppAccess.fromManifest(found?.access).profiles.some(([name]) => name === grant.profile)
      )
        return refuse(`${args.app} has no role \`${grant.profile}\`.`);
      org.setGrant(row.app, subject, grant.kind === "none" ? null : grant, until);
      return ok({});
    }
    case "admin.apps.versions": {
      const row = find(org, args.app);
      if (row === null) return refuse(`No app ${args.app} here.`);
      const state = org.installState(row.app);
      if (state === null) return refuse(`${args.app} is not installed from sealed bundles.`);
      const list = org.revocations();
      return ok({
        live: state.current ? version(state.current, true, list) : null,
        kept: state.kept.map((r) => version(r, false, list)),
        waiting: state.pending
          ? {
              version: version(state.pending.release, false, list),
              added: state.pending.added,
              permissions: permissionChanges(
                state.current?.permissions as Permissions | undefined,
                state.pending.release.permissions as Permissions,
              ),
            }
          : null,
        history: org.installHistory(row.app),
      });
    }
    case "admin.trust.get":
      return ok(trustPolicy(org));
    case "admin.trust.set":
      org.setOnlyTrusted(args.only_trusted);
      if (args.official_builds_only !== undefined)
        org.setOfficialBuildsOnly(args.official_builds_only);
      if (args.isolation !== undefined) org.setIsolation(args.isolation);
      return ok(trustPolicy(org));
    case "admin.trust.check":
      await org.refreshRevocations();
      return ok(trustCheck(org));
    case "admin.ai.get":
      return ok(org.ai(by).view());
    case "admin.ai.set":
      return ok(await org.ai(by).set(args));
    case "admin.ai.usage":
      return ok(org.ai(by).usage(args.month));
    case "admin.apps.approve":
    case "admin.apps.decline":
    case "admin.apps.rollback": {
      const row = find(org, args.app);
      if (row === null) return refuse(`No app ${args.app} here.`);
      if (row.app === caller)
        return refuse("An app cannot switch its own version: it updates itself.");
      const result =
        op === "admin.apps.approve"
          ? await org.approveInstall(row.app, by)
          : op === "admin.apps.decline"
            ? await org.declineInstall(row.app, by)
            : await org.rollbackInstall(row.app, args.to, args.restore);
      if (!result.ok) return refuse(`${result.code} ${result.message}`);
      if (op === "admin.apps.decline") return ok({});
      return ok({ version: result.version ?? org.installState(row.app)?.current?.version ?? "" });
    }
    case "admin.secrets.list": {
      const row = find(org, args.app);
      if (row === null) return refuse(`No app ${args.app} here.`);
      const set = org.secretsSet(row.app);
      return ok({
        secrets: org
          .secretDeclarations(row.app)
          .filter((d) => d.scope === "app")
          .map((d) => {
            const given = set.get(d.name);
            return {
              name: d.name,
              why: d.why,
              set: given !== undefined,
              updated_at: given === undefined ? null : iso(given.updated),
              updated_by: given?.by ?? null,
            };
          }),
      });
    }
    case "admin.secrets.set":
    case "admin.secrets.delete": {
      const row = find(org, args.app);
      if (row === null) return refuse(`No app ${args.app} here.`);
      const declared = org
        .secretDeclarations(row.app)
        .some((d) => d.scope === "app" && d.name === args.name);
      if (!declared) return refuse(`The app ${args.app} declares no secret ${args.name}.`);
      if (op === "admin.secrets.delete")
        return ok({ deleted: org.deleteSecret(row.app, args.name) });
      const at = await org.setSecret(row.app, args.name, args.value, by);
      return ok({ updated_at: iso(at) });
    }
    case "admin.settings.list": {
      const view = org.settings(args.app);
      return view === null ? refuse(`There is no app ${args.app}.`) : ok(view);
    }
    case "admin.settings.set":
    case "admin.settings.delete":
    case "admin.settings.order": {
      const { app, ...change } = args;
      const kind = { set: "set", delete: "unset", order: "order" }[op.slice(15)];
      const made = await org.changeSetting(app, { do: kind, ...change } as SettingChange, by);
      if ("refused" in made) return refuse(made.refused);
      return ok(op === "admin.settings.delete" ? { deleted: made.changed } : {});
    }
    case "admin.audit.search": {
      const row = args.app === undefined ? null : find(org, args.app);
      if (args.app !== undefined && row === null) return refuse(`No app ${args.app} here.`);
      const matching = (await org.auditOfApps())
        .filter((e) => row === null || e.app_id === row.app)
        .filter((e) => args.person === undefined || e.actor.id === args.person)
        .filter((e) => args.decision === undefined || e.decision === args.decision);
      const events = newestFirst(matching, args.before);
      const limit = (args.limit as number | undefined) ?? 100;
      return ok({ events: events.slice(0, limit), more: events.length > limit });
    }
    case "admin.logs.search":
    case "admin.logs.run":
    case "admin.metrics.get":
    case "admin.errors.list": {
      const row = find(org, args.app);
      if (row === null) return refuse(`No app ${args.app} here.`);
      return ok(await telemetryOp(org.telemetryOf(row.app), op, args));
    }
    case "admin.quotas.get":
    case "admin.quotas.set": {
      const row = find(org, args.app);
      if (row === null) return refuse(`No app ${args.app} here.`);
      const host = org.quotasOf(row.app);
      if (op === "admin.quotas.get") return ok({ quotas: await host.quotas() });
      const set = await host.setQuota(args.name, args.limit);
      return set.ok ? ok(set.quota) : refuse(set.message);
    }
    case "admin.embeds.get":
    case "admin.embeds.set": {
      const row = find(org, args.app);
      if (row === null) return refuse(`No app ${args.app} here.`);
      const host = org.embedsOf(row.app);
      const sites =
        op === "admin.embeds.get" ? await host.embeds() : await host.setEmbeds(args.sites);
      return sites === null ? refuse(`${args.app} is not installed yet.`) : ok({ sites });
    }
    case "admin.mail.blocked": {
      const limit = (args.limit as number | undefined) ?? 100;
      const found = org.blockedAddresses(args.search ?? "", limit + 1);
      const addresses = found
        .slice(0, limit)
        .map((a) => ({ ...a, at: new Date(a.at).toISOString() }));
      return ok({ addresses, more: found.length > limit });
    }
    case "admin.mail.unblock":
      return ok({ unblocked: org.unblockMail(args.email) });
    default:
      return { ok: false, kind: "unknown_op", message: "Not an Administration op." };
  }
}
