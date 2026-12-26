/**
 * An Organization in memory: what a server answers to the Administration ops (`admin.*`,
 * P2-14). The tests of Administration run on it, through HostFake, as the e2e test runs on the
 * Local Runtime; it checks the admin's own rights the same way (the platform permissions of
 * their teams), and keeps what each op changed so that a test can read it back.
 */
import {
  MetricsFilter,
  RunFilter,
  hostError,
  type AuditEvent,
  type OpResult,
} from "@stackforge/contracts/host-api";
import type { SettingChange } from "@stackforge/contracts/settings";
import {
  ADMIN_TEAM,
  Accounts,
  BUILT_IN_TEAMS,
  CONNECTED_PATH,
  Failure,
  adminOpPermission,
  isAccountsOp,
  isMarketplaceOp,
  isOpenMarketplaceOp,
  marketplaceOp,
  parseSubject,
  platformPermissionsOf,
  recordedOutside,
  SETTING_SCHEMA,
  SettingRefused,
  SettingStore,
  type DeclaredSettings,
  type ConnectorDeclaration,
  type MarketplaceApp,
  type Outside,
  type MarketplaceRequest,
  type Grant,
  type Telemetry,
} from "@stackforge/host-core";

import type { AppQuotas } from "./host/fake.ts";
import { memorySqlite } from "./host/sqlite.ts";

const NO_SETTINGS: DeclaredSettings = { settings: {}, flags: {} };

export interface OrgPerson {
  email: string;
  name?: string;
  kind?: "member" | "guest";
  teams?: string[];
  disabled?: boolean;
  /** When one of their sessions was last used (ISO); null when they never signed in. */
  last_seen_at?: string | null;
  /** Whether a Forgeron account is linked. */
  linked?: boolean;
  passkeys?: number;
}

export interface OrgVersion {
  version: string;
  digest?: string;
  /** The permissions it asks for, as the manifest writes them (`{ level, why, targets }`). */
  permissions?: Record<string, { level?: string; why?: string; targets?: string[] }>;
  received_at?: string;
}

export interface OrgApp {
  /** The manifest id; default `forgeron.<label>`. */
  appId?: string;
  name: string;
  levels?: string[];
  profiles?: Record<string, { label?: string; levels: string[]; default?: boolean }>;
  /** Subject (`everyone`, `team:<id>`, `person:<id>`) to grant. */
  access?: Record<string, Grant>;
  /** When a grant ends by itself (ISO), by subject. */
  until?: Record<string, string>;
  /** Installed from sealed bundles: the live version, older ones newest first, the one waiting. */
  live?: OrgVersion;
  kept?: OrgVersion[];
  waiting?: OrgVersion & { added?: string[] };
  /** The secrets it declares (`resources.secrets`), by name with why. */
  secrets?: Record<string, string>;
  /** What the manifest declares: `declaredSettings(manifest)`. */
  settings?: DeclaredSettings;
  /** The connectors it declares, by name. */
  connectors?: Record<string, Omit<ConnectorDeclaration, "name">>;
}

export interface OrgFakeOptions {
  people?: Record<string, OrgPerson>;
  /** Teams besides the built-in ones (admin, developer), by id. */
  teams?: Record<string, { name: string; permissions?: string[] }>;
  apps?: Record<string, OrgApp>;
  /** The audit of each app's host, read by `admin.audit.search`. */
  audit?: () => AuditEvent[];
  /** What each app's host kept of its runs (`HostFake.telemetry`), by address label. */
  telemetry?: Record<string, Telemetry>;
  /** What each app may use (`HostFake.quotas`), by address label. */
  quotas?: Record<string, AppQuotas>;
  /** The addresses the apps no longer write to, latest first. */
  blockedMail?: OpResult<"admin.mail.blocked">["addresses"];
  now?: () => string;
  /** The assistants people connected, the latest first. */
  connections?: OpResult<"admin.assistants.list">["connections"];
  /** What the services of the connectors answer; nothing unless given. */
  outside?: Outside;
  /** The Forgeron apps the Marketplace offers; installing one puts it in `apps`. */
  marketplace?: MarketplaceApp[];
}

const refuse = (kind: Parameters<typeof hostError>[0], message: string): never => {
  throw new Failure(hostError(kind, message));
};

const without = (args: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(args).filter(([name]) => name !== key));

const version = (v: OrgVersion, now: string, live: boolean) => ({
  version: v.version,
  digest: v.digest ?? `sha256:${v.version}`,
  received_at: v.received_at ?? now,
  live_since: live ? (v.received_at ?? now) : null,
  sealed_by: ["forgeron"],
  distribution: "internal",
  trust_level: "developer" as const,
});

/** What each permission of `next` is, against `live`: new, widened (more targets) or the same. */
export function permissionChanges(
  live: OrgVersion["permissions"] = {},
  next: OrgVersion["permissions"] = {},
) {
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

export class OrgFake {
  onlyTrusted = false;
  /** The Vault: values by `<app>/<name>`, with who set them and when. Tests may read it. */
  readonly vault = new Map<string, { value: string; at: string; by: string }>();
  /** What was given to the settings and flags of the apps. Tests may read it. */
  readonly settings: SettingStore;
  officialBuildsOnly = false;
  isolation: { on: boolean; allow: string[] } = { on: false, allow: [] };
  readonly people: Map<string, Required<Omit<OrgPerson, "name">> & { name: string | null }>;
  readonly teams: Map<string, { name: string; permissions: string[] }>;
  readonly apps: Map<string, OrgApp>;
  readonly invitations: {
    id: string;
    email: string;
    teams: string[];
    invited_by: string | null;
    expires_at: string;
  }[] = [];
  /** The ways to sign in besides a passkey and a mailed code. */
  signIn = { forgeron: true };
  /** The assistants people connected, the latest first. */
  readonly connections: OpResult<"admin.assistants.list">["connections"];
  readonly marketplaceApps: MarketplaceApp[];
  /** The addresses the apps no longer write to, latest first. */
  readonly blockedMail: OpResult<"admin.mail.blocked">["addresses"];
  readonly marketplaceRequests: MarketplaceRequest[] = [];
  readonly #audit: () => AuditEvent[];
  readonly #telemetry: Record<string, Telemetry>;
  readonly #quotas: Record<string, AppQuotas>;
  readonly #embeds = new Map<string, string[]>();
  readonly #now: () => string;
  #invited = 0;
  /** The accounts and the clients of `admin.connectors.*` and `admin.oauth.*`. */
  readonly accounts: Accounts;

  constructor(options: OrgFakeOptions = {}) {
    this.people = new Map(
      Object.entries(options.people ?? {}).map(([id, p]) => [
        id,
        {
          email: p.email,
          name: p.name ?? null,
          kind: p.kind ?? "member",
          teams: [...(p.teams ?? [])],
          disabled: p.disabled ?? false,
          last_seen_at: p.last_seen_at ?? null,
          linked: p.linked ?? false,
          passkeys: p.passkeys ?? 0,
        },
      ]),
    );
    this.teams = new Map<string, { name: string; permissions: string[] }>();
    for (const t of BUILT_IN_TEAMS)
      this.teams.set(t.id, { name: t.name, permissions: [...t.permissions] });
    for (const [id, t] of Object.entries(options.teams ?? {}))
      this.teams.set(id, { name: t.name, permissions: [...(t.permissions ?? [])] });
    this.apps = new Map(Object.entries(options.apps ?? {}));
    this.marketplaceApps = options.marketplace ?? [];
    this.connections = [...(options.connections ?? [])];
    this.blockedMail = [...(options.blockedMail ?? [])];
    this.#audit = options.audit ?? (() => []);
    this.#telemetry = options.telemetry ?? {};
    this.#quotas = options.quotas ?? {};
    this.#now = options.now ?? (() => new Date().toISOString());
    const sql = memorySqlite();
    sql.exec(SETTING_SCHEMA);
    this.settings = new SettingStore(sql);
    const at = (app: string, person: string, name: string) =>
      person === "" ? `${app}/${name}` : `${app}/${person}/${name}`;
    const flows = new Map<string, string>();
    this.accounts = new Accounts({
      open: async (app, person, name) => this.vault.get(at(app, person, name))?.value,
      keep: async (app, person, name, value, by) =>
        this.vault.set(at(app, person, name), { value, at: this.#now(), by }),
      forget: (app, person, name) => this.vault.delete(at(app, person, name)),
      known: (app) =>
        new Map(
          [...this.vault]
            .filter(([key]) => key.startsWith(`${app}/`))
            .map(([key, set]) => [key.slice(app.length + 1), set]),
        ),
      declared: (app) =>
        Object.entries(this.apps.get(app)?.connectors ?? {}).map(([name, c]) => ({ name, ...c })),
      flows: {
        put: (state, flow) => void flows.set(state, flow),
        take: (state) => {
          const flow = flows.get(state) ?? null;
          flows.delete(state);
          return flow;
        },
      },
      outside: options.outside ?? recordedOutside({}),
      now: () => Date.parse(this.#now()),
      random: () => crypto.randomUUID(),
      ownDomains: [],
      callback: () => `https://acme.test${CONNECTED_PATH}`,
      agents: { connected: () => 0, close: () => {} },
    });
  }

  #trust() {
    return {
      only_trusted: this.onlyTrusted,
      official_builds_only: this.officialBuildsOnly,
      isolation: this.isolation,
    };
  }

  /** The platform permissions a person holds through their teams. */
  rights(person: string): string[] {
    const p = this.people.get(person);
    if (p === undefined || p.disabled) return [];
    return platformPermissionsOf(p.teams.flatMap((t) => this.teams.get(t)?.permissions ?? []));
  }

  /** The server side of `admin.*`, as HostFake's `admin` option takes it. */
  admin = (op: string, input: unknown, by: string): unknown => {
    const needed = adminOpPermission(op);
    if (needed === undefined) return refuse("unknown_op", `No Administration op \`${op}\`.`);
    const held = this.rights(by);
    const person = this.people.get(by);
    const open = isOpenMarketplaceOp(op) && person !== undefined && !person.disabled;
    if (!open && !held.includes(needed)) {
      return refuse("permission_denied", `You need the permission \`${needed}\` for this.`);
    }
    const args = input as Record<string, any>;
    if (isMarketplaceOp(op))
      return this.#marketplace(op, args, by, held.includes("marketplace.write"));
    if (isAccountsOp(op)) {
      const { app = "" } = args;
      if (app !== "") this.#app(app);
      return this.accounts
        .admin(op, app, args, by)
        .then((done) => (done.ok ? done.value : refuse("precondition_failed", done.why)));
    }
    switch (op) {
      case "admin.members.list":
        return {
          people: [...this.people].map(([id, p]) => ({ id, ...p, teams: [...p.teams].sort() })),
          invitations: this.invitations,
        };
      case "admin.members.invite": {
        const email = String(args.email).trim().toLowerCase();
        if ([...this.people.values()].some((p) => p.email === email))
          return refuse("precondition_failed", `${email} is already a person here.`);
        for (const team of args.teams as string[]) this.#team(team);
        return { invitation: this.#invite(email, args.teams as string[], by) };
      }
      case "admin.members.cancel_invitation":
        this.#withdraw(args.invitation);
        return {};
      case "admin.members.renew_invitation": {
        const { email, teams } = this.#withdraw(args.invitation);
        const known = teams.filter((t) => this.teams.has(t));
        return { invitation: this.#invite(email, known, by) };
      }
      case "admin.members.sign_out":
        this.#person(args.person);
        return {};
      case "admin.sign_in.get":
        return { ...this.signIn };
      case "admin.sign_in.set":
        this.signIn = { forgeron: args.forgeron === true };
        return { ...this.signIn };
      case "admin.assistants.list":
        return { connections: [...this.connections] };
      case "admin.assistants.disconnect": {
        const at = this.connections.findIndex((c) => c.id === args.connection);
        if (at < 0) return refuse("precondition_failed", "This assistant is no longer connected.");
        this.connections.splice(at, 1);
        return {};
      }
      case "admin.members.set_disabled":
        if (args.disabled === true) this.#keepsAnAdmin(args.person);
        this.#person(args.person).disabled = args.disabled as boolean;
        return {};
      case "admin.teams.list":
        return {
          teams: [...this.teams].map(([id, t]) => ({
            id,
            name: t.name,
            people: [...this.people].filter(([, p]) => p.teams.includes(id)).map(([pid]) => pid),
          })),
        };
      case "admin.teams.put": {
        const existing = this.teams.get(args.id);
        this.teams.set(args.id, { name: args.name, permissions: existing?.permissions ?? [] });
        return {};
      }
      case "admin.teams.delete": {
        this.#team(args.id);
        if (BUILT_IN_TEAMS.some((t) => t.id === args.id))
          return refuse("precondition_failed", `The team \`${args.id}\` is built in: it stays.`);
        this.teams.delete(args.id);
        for (const p of this.people.values()) p.teams = p.teams.filter((t) => t !== args.id);
        for (const app of this.apps.values())
          if (app.access) app.access = without(app.access, `team:${args.id}`) as typeof app.access;
        return {};
      }
      case "admin.teams.set_member": {
        this.#team(args.team);
        const p = this.#person(args.person);
        if (args.member !== true && args.team === ADMIN_TEAM) this.#keepsAnAdmin(args.person);
        p.teams = p.teams.filter((t) => t !== args.team);
        if (args.member === true) p.teams.push(args.team);
        return {};
      }
      case "admin.apps.list":
        return {
          apps: [...this.apps].map(([id, a]) => ({
            id,
            app_id: a.appId ?? `forgeron.${id}`,
            name: a.name,
            version: a.live?.version ?? "0.0.0",
            levels: ["read", "write", "delete", "admin", ...(a.levels ?? [])],
            profiles: Object.entries(a.profiles ?? {}).map(([name, p]) => ({
              name,
              label: p.label ?? name,
              levels: p.levels,
              default: p.default ?? false,
            })),
            access: Object.entries(a.access ?? {}).map(([subject, grant]) => {
              const until = a.until?.[subject];
              return { subject, grant, ...(until === undefined ? {} : { until }) };
            }),
            installed: a.live !== undefined,
            waiting: a.waiting !== undefined,
          })),
        };
      case "admin.apps.set_access": {
        const app = this.#app(args.app);
        const grant = args.grant as Grant;
        if (grant.kind === "profile" && app.profiles?.[grant.profile] === undefined)
          return refuse("precondition_failed", `${args.app} has no role \`${grant.profile}\`.`);
        if (parseSubject(args.subject) === null)
          return refuse("precondition_failed", `\`${args.subject}\` is not a subject.`);
        if (args.subject.startsWith("person:")) this.#person(args.subject.slice(7));
        if (args.until !== undefined && args.until <= this.#now())
          return refuse("precondition_failed", "The access would end in the past.");
        app.until = without(app.until ?? {}, args.subject) as Record<string, string>;
        if (args.until !== undefined && grant.kind !== "none") app.until[args.subject] = args.until;
        const access = { ...app.access };
        if (grant.kind === "none") delete access[args.subject];
        else access[args.subject] = grant;
        app.access = access;
        return {};
      }
      case "admin.trust.get":
        return this.#trust();
      case "admin.trust.set":
        this.onlyTrusted = Boolean(args.only_trusted);
        if (args.official_builds_only !== undefined)
          this.officialBuildsOnly = Boolean(args.official_builds_only);
        if (args.isolation !== undefined) this.isolation = args.isolation as OrgFake["isolation"];
        return this.#trust();
      case "admin.trust.check":
        return {
          sequence: 0,
          issued_at: null,
          next_update: null,
          stale: false,
          versions: [...this.apps].flatMap(([app, { live, kept, waiting }]) =>
            [
              ...(live ? [{ v: live, state: "live" }] : []),
              ...(kept ?? []).map((v) => ({ v, state: "kept" })),
              ...(waiting ? [{ v: waiting, state: "waiting" }] : []),
            ].map(({ v, state }) => {
              const { version: number, digest } = version(v, this.#now(), false);
              return { app, version: number, digest, state, revoked: null };
            }),
          ),
        };
      case "admin.apps.versions": {
        const app = this.#installed(args.app);
        const now = this.#now();
        return {
          live: app.live ? version(app.live, now, true) : null,
          kept: (app.kept ?? []).map((v) => version(v, now, false)),
          waiting: app.waiting
            ? {
                version: version(app.waiting, now, false),
                added: app.waiting.added ?? [],
                permissions: permissionChanges(app.live?.permissions, app.waiting.permissions),
              }
            : null,
          history: [],
        };
      }
      case "admin.apps.approve": {
        const app = this.#installed(args.app);
        if (app.waiting === undefined)
          return refuse("precondition_failed", `No version of ${args.app} is waiting.`);
        if (app.live) app.kept = [app.live, ...(app.kept ?? [])];
        app.live = app.waiting;
        delete app.waiting;
        return { version: app.live.version };
      }
      case "admin.apps.decline": {
        const app = this.#installed(args.app);
        delete app.waiting;
        return {};
      }
      case "admin.apps.rollback": {
        const app = this.#installed(args.app);
        const target = (app.kept ?? []).find((v) => v.version === args.to);
        if (target === undefined)
          return refuse("precondition_failed", `${args.app} keeps no version ${args.to}.`);
        app.kept = [app.live!, ...(app.kept ?? []).filter((v) => v !== target)];
        app.live = target;
        return { version: target.version };
      }
      case "admin.secrets.list": {
        const app = this.#app(args.app);
        return {
          secrets: Object.entries(app.secrets ?? {}).map(([name, why]) => {
            const set = this.vault.get(`${args.app}/${name}`);
            return {
              name,
              why,
              set: set !== undefined,
              updated_at: set?.at ?? null,
              updated_by: set?.by ?? null,
            };
          }),
        };
      }
      case "admin.secrets.set":
      case "admin.secrets.delete": {
        const app = this.#app(args.app);
        if (app.secrets?.[args.name] === undefined)
          return refuse("precondition_failed", `${args.app} declares no secret ${args.name}.`);
        const key = `${args.app}/${args.name}`;
        if (op === "admin.secrets.delete") return { deleted: this.vault.delete(key) };
        const at = this.#now();
        this.vault.set(key, { value: String(args.value), at, by });
        return { updated_at: at };
      }
      case "admin.settings.list":
        return this.settings.view(args.app, this.#app(args.app).settings ?? NO_SETTINGS);
      case "admin.settings.set":
      case "admin.settings.delete":
      case "admin.settings.order": {
        const { app, ...change } = args;
        const kind = { set: "set", delete: "unset", order: "order" }[op.slice(15)];
        const changed = this.#changeSetting(app, { do: kind, ...change } as SettingChange, by);
        return op === "admin.settings.delete" ? { deleted: changed } : {};
      }
      case "admin.audit.search": {
        const matching = this.#audit()
          .filter(
            (e) =>
              args.app === undefined ||
              e.app_id === (this.apps.get(args.app)?.appId ?? `forgeron.${args.app}`),
          )
          .filter((e) => args.person === undefined || e.actor.id === args.person)
          .filter((e) => args.decision === undefined || e.decision === args.decision)
          .filter((e) => args.before === undefined || e.at < args.before)
          .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.seq - a.seq));
        const limit = (args.limit as number | undefined) ?? 100;
        return { events: matching.slice(0, limit), more: matching.length > limit };
      }
      case "admin.logs.search":
        return this.#telemetryOf(args.app).search(RunFilter.parse(without(args, "app")));
      case "admin.logs.run":
        return { detail: this.#telemetryOf(args.app).run(args.run) };
      case "admin.metrics.get":
        return this.#telemetryOf(args.app).metrics(MetricsFilter.parse(without(args, "app")));
      case "admin.errors.list":
        return { errors: this.#telemetryOf(args.app).errors() };
      case "admin.quotas.get":
        return this.#quotasOf(args.app)
          .read()
          .then((quotas) => ({ quotas }));
      case "admin.quotas.set": {
        const quotas = this.#quotasOf(args.app);
        quotas.set(args.name, args.limit);
        return quotas.read().then((all) => all.find((q) => q.name === args.name));
      }
      case "admin.embeds.get":
      case "admin.embeds.set": {
        if (!this.apps.has(args.app)) refuse("precondition_failed", `No app ${args.app} here.`);
        if (op === "admin.embeds.set") this.#embeds.set(args.app, args.sites);
        return { sites: this.#embeds.get(args.app) ?? [] };
      }
      case "admin.mail.blocked": {
        const found = this.blockedMail.filter((a) => a.email.includes(args.search ?? ""));
        const limit = args.limit ?? 100;
        return { addresses: found.slice(0, limit), more: found.length > limit };
      }
      case "admin.mail.unblock": {
        const at = this.blockedMail.findIndex((a) => a.email === args.email.toLowerCase());
        if (at >= 0) this.blockedMail.splice(at, 1);
        return { unblocked: at >= 0 };
      }
      default:
        return refuse("unknown_op", `No Administration op \`${op}\`.`);
    }
  };

  #quotasOf(app: string): AppQuotas {
    return this.#quotas[app] ?? refuse("precondition_failed", `No app ${app} here.`);
  }

  #telemetryOf(app: string): Telemetry {
    return this.#telemetry[app] ?? refuse("precondition_failed", `No app ${app} here.`);
  }

  #marketplace(op: string, args: Record<string, any>, by: string, admin: boolean): unknown {
    const reply = marketplaceOp(
      {
        catalog: () => this.marketplaceApps,
        installed: () => [...this.apps.values()].filter((a) => a.live).map((a) => a.appId ?? ""),
        requests: () => this.marketplaceRequests,
        addRequest: (r) => this.marketplaceRequests.push(r),
        clearRequests: (app) => {
          for (let i = this.marketplaceRequests.length - 1; i >= 0; i -= 1)
            if (this.marketplaceRequests[i]?.app_id === app) this.marketplaceRequests.splice(i, 1);
        },
        install: async (app) => {
          const found = this.marketplaceApps.find((a) => a.app_id === app);
          if (found === undefined) return { ok: false, message: "Not in the Marketplace." };
          const label = app.split(".")[1] ?? app;
          this.apps.set(label, {
            appId: app,
            name: found.name,
            live: { version: found.version },
          });
          return { ok: true, version: found.version };
        },
        now: this.#now,
      },
      op,
      args,
      by,
      admin,
    );
    // The reply of a Promise-free store is still a promise: the op resolves it.
    return reply.then((r) =>
      r.ok
        ? r.value
        : refuse(r.kind === "unknown_op" ? "unknown_op" : "precondition_failed", r.message),
    );
  }

  #invite(email: string, teams: string[], by: string) {
    this.#invited += 1;
    const invitation = {
      id: `inv_${this.#invited}`,
      email,
      teams,
      invited_by: by,
      expires_at: new Date(Date.parse(this.#now()) + 7 * 86_400_000).toISOString(),
    };
    this.invitations.push(invitation);
    return invitation;
  }

  #withdraw(id: string) {
    const at = this.invitations.findIndex((i) => i.id === id);
    const [gone] = at < 0 ? [] : this.invitations.splice(at, 1);
    return gone ?? refuse("precondition_failed", "This invitation no longer waits for an answer.");
  }

  /** Refuses what would leave the Organization without an active admin. */
  #keepsAnAdmin(person: string) {
    const admins = [...this.people].filter(([, p]) => !p.disabled && p.teams.includes(ADMIN_TEAM));
    if (admins.length === 1 && admins[0]?.[0] === person)
      refuse("precondition_failed", "The Organization needs at least one admin.");
  }

  #person(id: string) {
    return this.people.get(id) ?? refuse("precondition_failed", `No person ${id}.`);
  }

  #team(id: string) {
    return this.teams.get(id) ?? refuse("precondition_failed", `No team ${id}.`);
  }

  #app(id: string) {
    return this.apps.get(id) ?? refuse("precondition_failed", `No app ${id} here.`);
  }

  #changeSetting(id: string, change: SettingChange, by: string): boolean {
    try {
      return this.settings.change(id, change, {
        declared: this.#app(id).settings ?? NO_SETTINGS,
        known: (kind, one) => (kind === "team" ? this.teams : this.people).has(one),
        called: id,
        by,
        now: Math.floor(Date.parse(this.#now()) / 1000),
      });
    } catch (error) {
      if (error instanceof SettingRefused) return refuse("precondition_failed", error.message);
      throw error;
    }
  }

  #installed(id: string) {
    const app = this.#app(id);
    return app.live === undefined
      ? refuse("precondition_failed", `${id} is not installed from sealed bundles.`)
      : app;
  }
}
