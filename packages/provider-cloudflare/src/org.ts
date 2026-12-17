/**
 * Forgeron Cloud's Org Host on a Durable Object (D-044): one per Organization, it keeps the
 * people, their teams, what each installed app gives each subject, and the sessions. The front
 * door asks it who a request comes from and with which levels of the app; the App Host then
 * acts for that person. Every rule comes from host-core's access engine, the same as
 * sf-core::access (fixtures/access/parity.json), so the cloud and a self-hosted server decide
 * alike. Proving who a person is (passkey, mail code, company sign-in) is the sign-in's work
 * (C10): this object only starts the session once it is proven.
 */
import { DurableObject } from "cloudflare:workers";
import type { TrustRoot } from "@stackforge/contracts/trust";
import {
  InstallError,
  Installer,
  emptyInstallState,
  sealedBuildRule,
  type HistoryEntry,
  type InstallRuntime,
  type InstallState,
  type Outcome,
  type Release,
  type Update,
} from "@stackforge/host-core/install";

import type { AppHostObject, HostBindings, RestorePoint } from "./hosts.ts";
import {
  ALGORITHMS,
  fromBase64Url,
  verifyAssertion,
  verifyRegistration,
  type AssertionResponse,
  type PasskeyRefusal,
  type RegistrationResponse,
  type StoredPasskey,
} from "./passkey.ts";
import {
  AppAccess,
  DEFAULT_SESSION_POLICY,
  appSessionExpiry,
  checkSession,
  isTeamId,
  parseSubject,
  sha256,
  startSession,
  subjectsOf,
  toBase64Url,
  touchSession,
  ulid,
  type Assurance,
  type Decision,
  type Grant,
  type Grants,
  type Method,
  type OrgSession,
  type SessionRefusal,
  type Subject,
} from "@stackforge/host-core";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sf_person (id TEXT PRIMARY KEY, name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS sf_member (person TEXT NOT NULL, team TEXT NOT NULL,
    PRIMARY KEY (person, team))`,
  `CREATE TABLE IF NOT EXISTS sf_app (app TEXT PRIMARY KEY, access TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE)`,
  `CREATE TABLE IF NOT EXISTS sf_grant (app TEXT NOT NULL, subject TEXT NOT NULL,
    grant_json TEXT NOT NULL, PRIMARY KEY (app, subject))`,
  `CREATE TABLE IF NOT EXISTS sf_session (id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE,
    person TEXT NOT NULL, created INTEGER NOT NULL, method TEXT NOT NULL,
    assured_at INTEGER NOT NULL, touched INTEGER NOT NULL, expires INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sf_app_session (id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE,
    parent TEXT NOT NULL, app TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_handoff (code TEXT PRIMARY KEY, parent TEXT NOT NULL,
    app TEXT NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_sign_in_code (email TEXT PRIMARY KEY, code TEXT NOT NULL,
    expires INTEGER NOT NULL, attempts INTEGER NOT NULL, window INTEGER NOT NULL,
    sent INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_passkey (id TEXT PRIMARY KEY, person TEXT NOT NULL,
    alg INTEGER NOT NULL, jwk TEXT NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL,
    used INTEGER)`,
  `CREATE TABLE IF NOT EXISTS sf_org_config (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_install (app TEXT PRIMARY KEY, state TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_install_history (seq INTEGER PRIMARY KEY, app TEXT NOT NULL,
    entry TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_app_code (app TEXT PRIMARY KEY, digest TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_challenge (challenge TEXT PRIMARY KEY, purpose TEXT NOT NULL,
    session TEXT, expires INTEGER NOT NULL)`,
];

/** A handshake code lives 30 seconds and is used once (C10). */
const HANDOFF_SECONDS = 30;

/**
 * A code by mail: 6 digits, 10 minutes, burned after 5 wrong tries (C10, the same as the Rust
 * runtime); at most 5 sent to one address in an hour, so nobody floods a mailbox from here.
 */
export const SIGN_IN_CODE = { digits: 6, seconds: 10 * 60, attempts: 5, perHour: 5 } as const;
/** A passkey ceremony has 5 minutes to come back, once. */
const CHALLENGE_SECONDS = 5 * 60;

/** Who a request comes from, for one app: what the front door hands the App Host and the app. */
export interface ResolvedPerson {
  kind: "user";
  id: string;
  session: string;
  /** The levels the person holds in this app, sorted (`ctx.person.levels`). */
  levels: string[];
  assurance: Assurance;
}

export type Refusal = SessionRefusal | "unknown_session" | "app_not_installed";

/** Why a sign-in did not open a session. */
export type SignInRefusal = "wrong_code" | "unknown_passkey" | PasskeyRefusal;

/** A session the sign-in opened: the token goes once into the Organization's cookie. */
export interface Opened {
  ok: true;
  token: string;
  /** Seconds since the epoch. */
  expires: number;
}

/** Where a passkey ceremony runs: the sign-in address of the Organization. */
export interface RelyingParty {
  origin: string;
  rpId: string;
}

/** What the page passes to `navigator.credentials` (its bytes in base64url). */
export interface PasskeyOptions {
  challenge: string;
  /** Registering only: who the passkey is for, and the keys the person already has. */
  user?: { id: string; name: string; displayName: string };
  exclude?: string[];
  algorithms: readonly number[];
}

export type Resolution = { ok: true; person: ResolvedPerson } | { ok: false; reason: Refusal };

/** An installed app, as the front door finds it from an address. */
export interface InstalledApp {
  app: string;
  slug: string;
  /** The bundle that serves (`sha256:` of its bundle.json); `null` before any install. */
  digest: string | null;
}

/** What the Organization trusts, and who it is: set by Forgeron Cloud's control plane. */
export interface OrganizationConfig {
  /** Its handle: `moreau` serves `<app>.moreau.<domain>`. */
  handle: string;
  root: TrustRoot;
  /** Revoked things as `<kind>:<subject>`. */
  revoked?: string[];
  developerMode?: boolean;
}

/** How an install request ended. */
export type InstallResult =
  | {
      ok: true;
      app: string;
      outcome: "live" | "waiting-approval" | "already-live" | "skipped";
      version?: string;
      migrated?: string[];
      added?: string[];
    }
  | { ok: false; code: string; message: string; details: string[] };

const nowSeconds = () => Math.floor(Date.now() / 1000);

export class OrgHostObject extends DurableObject<HostBindings> {
  constructor(ctx: DurableObjectState, env: HostBindings) {
    super(ctx, env);
    for (const statement of SCHEMA) ctx.storage.sql.exec(statement);
  }

  #id(prefix: "per_" | "ses_"): string {
    return `${prefix}${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;
  }

  #rows(query: string, ...params: unknown[]): unknown[][] {
    return Array.from(this.ctx.storage.sql.exec(query, ...params).raw());
  }

  // --- people and teams ---

  addPerson(person: { name: string; email: string }): string {
    const id = this.#id("per_");
    this.ctx.storage.sql.exec(
      "INSERT INTO sf_person (id, name, email) VALUES (?, ?, ?)",
      id,
      person.name,
      person.email.trim().toLowerCase(),
    );
    return id;
  }

  /** Disables or enables a person: a disabled person's sessions no longer let them in. */
  setActive(person: string, active: boolean): void {
    this.ctx.storage.sql.exec(
      "UPDATE sf_person SET active = ? WHERE id = ?",
      active ? 1 : 0,
      person,
    );
  }

  addToTeam(person: string, team: string): void {
    if (!isTeamId(team)) throw new Error(`\`${team}\` is not a team id.`);
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO sf_member (person, team) VALUES (?, ?)",
      person,
      team,
    );
  }

  removeFromTeam(person: string, team: string): void {
    this.ctx.storage.sql.exec("DELETE FROM sf_member WHERE person = ? AND team = ?", person, team);
  }

  #teams(person: string): string[] {
    return this.#rows("SELECT team FROM sf_member WHERE person = ?", person).map((r) =>
      String(r[0]),
    );
  }

  // --- apps and grants ---

  /**
   * An app is installed, or updated: its `access` from the manifest. The first time, the admin
   * team gets every level and everyone the default profile; later the grants stay as written.
   */
  installApp(app: string, access: unknown, address?: string | null): void {
    // Its address in the Organization: by default the app's name, `crm` for `moreau.crm`.
    const slug = address ?? app.slice(app.indexOf(".") + 1);
    if (!/^[a-z][a-z0-9-]{0,38}$/.test(slug)) throw new Error(`\`${slug}\` is not an address.`);
    const sql = this.ctx.storage.sql;
    const known = this.#rows("SELECT 1 FROM sf_app WHERE app = ?", app).length > 0;
    sql.exec(
      "INSERT OR REPLACE INTO sf_app (app, access, slug) VALUES (?, ?, ?)",
      app,
      JSON.stringify(access ?? {}),
      slug,
    );
    if (known) return;
    for (const [subject, grant] of Object.entries(AppAccess.fromManifest(access).defaultGrants()))
      if (grant) this.setGrant(app, subject, grant);
  }

  /** The app at an address of the Organization (`<slug>.<org>.<domain>`). */
  appAt(slug: string): InstalledApp | null {
    const row = this.#rows(
      `SELECT a.app, a.slug, c.digest FROM sf_app a LEFT JOIN sf_app_code c ON c.app = a.app
       WHERE a.slug = ?`,
      slug,
    )[0];
    return row
      ? {
          app: String(row[0]),
          slug: String(row[1]),
          digest: row[2] === null ? null : String(row[2]),
        }
      : null;
  }

  /** What a subject is given in an app; `null` takes it away. */
  setGrant(app: string, subject: string, grant: Grant | null): void {
    if (parseSubject(subject) === null) throw new Error(`\`${subject}\` is not a subject.`);
    if (grant === null)
      this.ctx.storage.sql.exec("DELETE FROM sf_grant WHERE app = ? AND subject = ?", app, subject);
    else
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sf_grant (app, subject, grant_json) VALUES (?, ?, ?)",
        app,
        subject,
        JSON.stringify(grant),
      );
  }

  #app(app: string): { access: AppAccess; grants: Grants } | null {
    const row = this.#rows("SELECT access FROM sf_app WHERE app = ?", app)[0];
    if (!row) return null;
    const grants: Grants = {};
    for (const [subject, grant] of this.#rows(
      "SELECT subject, grant_json FROM sf_grant WHERE app = ?",
      app,
    ))
      grants[String(subject) as Subject] = JSON.parse(String(grant)) as Grant;
    return { access: AppAccess.fromManifest(JSON.parse(String(row[0]))), grants };
  }

  /** Whether a person may use what requires `level` in an app, and why. */
  decide(person: string, app: string, level: string): Decision {
    const found = this.#app(app);
    if (!found) return { decision: "deny", missing: level };
    return found.access.decide(subjectsOf(this.#teams(person)), found.grants, level);
  }

  // --- sessions ---

  /**
   * Starts a session for a person the sign-in has proven. The token goes to the browser once;
   * only its sha256 is kept.
   */
  startSession(person: string, method: Method): { session: string; token: string } {
    const { session, token } = this.#open(person, method);
    return { session, token };
  }

  #open(person: string, method: Method): { session: string; token: string; expires: number } {
    const now = nowSeconds();
    const s = startSession(DEFAULT_SESSION_POLICY, method, now);
    const session = this.#id("ses_");
    const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    this.ctx.storage.sql.exec(
      `INSERT INTO sf_session (id, token, person, created, method, assured_at, touched, expires)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      session,
      sha256(token),
      person,
      s.created,
      s.assurance.method,
      s.assurance.at,
      s.touched,
      s.expires,
    );
    return { session, token, expires: s.expires };
  }

  /** Signs out (by token) or ends a session (by id, an admin). */
  endSession(by: { token: string } | { session: string }): void {
    if ("token" in by)
      this.ctx.storage.sql.exec(
        "UPDATE sf_session SET revoked = 1 WHERE token = ?",
        sha256(by.token),
      );
    else this.ctx.storage.sql.exec("UPDATE sf_session SET revoked = 1 WHERE id = ?", by.session);
  }

  /** The Organization session of a token, checked and touched; or why it does not hold. */
  #orgSession(
    where: string,
    value: string,
  ): { id: string; person: string; s: OrgSession } | Refusal {
    const row = this.#rows(
      `SELECT s.id, s.person, s.created, s.method, s.assured_at, s.touched, s.expires, s.revoked,
         p.active FROM sf_session s JOIN sf_person p ON p.id = s.person WHERE s.${where} = ?`,
      value,
    )[0];
    if (!row) return "unknown_session";
    const [id, person, created, method, assuredAt, touched, expires, revoked, active] = row;
    const session: OrgSession = {
      created: Number(created),
      assurance: { method: method as Method, at: Number(assuredAt) },
      touched: Number(touched),
      expires: Number(expires),
      revoked: Number(revoked) === 1,
    };
    const now = nowSeconds();
    const refusal = checkSession(session, DEFAULT_SESSION_POLICY, Number(active) === 1, now);
    if (refusal !== null) return refusal;
    const moved = touchSession(session, DEFAULT_SESSION_POLICY, now);
    if (moved !== null) {
      this.ctx.storage.sql.exec(
        "UPDATE sf_session SET touched = ?, expires = ? WHERE id = ?",
        now,
        moved,
        id,
      );
      session.touched = now;
      session.expires = moved;
    }
    return { id: String(id), person: String(person), s: session };
  }

  /**
   * The handshake (C10), on the sign-in address: the Organization session of the person gives a
   * code for one app, used once within 30 seconds by that app's address.
   */
  handoff(
    orgToken: string,
    app: string,
  ): { ok: true; code: string } | { ok: false; reason: Refusal } {
    const org = this.#orgSession("token", sha256(orgToken));
    if (typeof org === "string") return { ok: false, reason: org };
    if (!this.#app(app)) return { ok: false, reason: "app_not_installed" };
    const code = toBase64Url(crypto.getRandomValues(new Uint8Array(24)));
    this.ctx.storage.sql.exec("DELETE FROM sf_handoff WHERE expires <= ?", nowSeconds());
    this.ctx.storage.sql.exec(
      "INSERT INTO sf_handoff (code, parent, app, expires) VALUES (?, ?, ?, ?)",
      sha256(code),
      org.id,
      app,
      nowSeconds() + HANDOFF_SECONDS,
    );
    return { ok: true, code };
  }

  /**
   * The app's address trades a handshake code for an app session: its token goes in the app's
   * own cookie, and it ends with the Organization session it comes from.
   */
  exchange(
    code: string,
    app: string,
  ): { ok: true; token: string; expires: number } | { ok: false; reason: Refusal } {
    const hash = sha256(code);
    const row = this.#rows("SELECT parent, app, expires FROM sf_handoff WHERE code = ?", hash)[0];
    this.ctx.storage.sql.exec("DELETE FROM sf_handoff WHERE code = ?", hash);
    if (!row || String(row[1]) !== app || Number(row[2]) <= nowSeconds())
      return { ok: false, reason: "unknown_session" };
    const org = this.#orgSession("id", String(row[0]));
    if (typeof org === "string") return { ok: false, reason: org };
    const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    this.ctx.storage.sql.exec(
      "INSERT INTO sf_app_session (id, token, parent, app) VALUES (?, ?, ?, ?)",
      this.#id("ses_"),
      sha256(token),
      org.id,
      app,
    );
    return { ok: true, token, expires: appSessionExpiry(org.s, DEFAULT_SESSION_POLICY) };
  }

  /**
   * Who an app session token is, in its app: its Organization session must still let the person
   * in (signed out, ended by an admin, or the person disabled ends every app session at once).
   */
  resolve(appToken: string, app: string): Resolution {
    const row = this.#rows(
      "SELECT id, parent FROM sf_app_session WHERE token = ? AND app = ?",
      sha256(appToken),
      app,
    )[0];
    if (!row) return { ok: false, reason: "unknown_session" };
    const org = this.#orgSession("id", String(row[1]));
    if (typeof org === "string") return { ok: false, reason: org };
    const found = this.#app(app);
    if (!found) return { ok: false, reason: "app_not_installed" };
    return {
      ok: true,
      person: {
        kind: "user",
        id: org.person,
        session: String(row[0]),
        levels: found.access.levelsOf(subjectsOf(this.#teams(org.person)), found.grants),
        assurance: org.s.assurance,
      },
    };
  }

  // --- installing versions (C7): the same rules as sf-install ---

  /** Who the Organization is and what it trusts. */
  configureOrganization(config: OrganizationConfig): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES ('organization', ?)",
      JSON.stringify(config),
    );
  }

  #organization(): OrganizationConfig {
    const row = this.#rows("SELECT v FROM sf_org_config WHERE k = 'organization'")[0];
    if (!row) throw new InstallError("SF7009", "This Organization is not set up yet.");
    return JSON.parse(String(row[0])) as OrganizationConfig;
  }

  /**
   * Runs an install step on one app's state, one at a time: the state and its history are
   * written together, and only when the step ends (a refusal changes nothing but the history).
   */
  async #installing(
    app: string,
    step: (installer: Installer, now: string) => Promise<Outcome | void>,
  ): Promise<InstallResult> {
    return this.ctx.blockConcurrencyWhile(async () => {
      let org: OrganizationConfig;
      try {
        org = this.#organization();
      } catch (error) {
        if (error instanceof InstallError)
          return {
            ok: false,
            code: error.code,
            message: "This Organization is not set up yet.",
            details: [],
          };
        throw error;
      }
      const row = this.#rows("SELECT state FROM sf_install WHERE app = ?", app)[0];
      const state = row ? (JSON.parse(String(row[0])) as InstallState) : emptyInstallState();
      const builders = org.root.authorities.filter((a) => a.role === "release-ca").map((a) => a.id);
      const installer = new Installer(
        state,
        this.#runtime(org.handle, app),
        sealedBuildRule(builders),
      );
      const now = new Date(Date.now()).toISOString().replace(/\.\d{3}Z$/, "Z");
      let outcome: Outcome | void;
      try {
        outcome = await step(installer, now);
      } catch (error) {
        this.#history(app, installer.history);
        if (error instanceof InstallError)
          return {
            ok: false,
            code: error.code,
            message: error.message.replace(/^SF\d{4}: /, ""),
            details: error.details,
          };
        throw error;
      }
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sf_install (app, state) VALUES (?, ?)",
        app,
        JSON.stringify(installer.state),
      );
      this.#history(app, installer.history);
      const live = installer.state.current;
      if (live) {
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO sf_app_code (app, digest) VALUES (?, ?)",
          app,
          live.digest,
        );
        // Grants are made at the first install and kept after; the levels follow the version.
        this.installApp(
          app,
          live.access,
          this.#rows("SELECT slug FROM sf_app WHERE app = ?", app)[0]?.[0] as string | undefined,
        );
      }
      const result: InstallResult = { ok: true, app, outcome: outcome ? outcome.kind : "live" };
      if (outcome?.kind === "live")
        Object.assign(result, { version: outcome.release.version, migrated: outcome.migrated });
      if (outcome?.kind === "waiting-approval")
        Object.assign(result, { version: outcome.release.version, added: outcome.added });
      return result;
    });
  }

  #history(app: string, entries: HistoryEntry[]): void {
    for (const entry of entries)
      this.ctx.storage.sql.exec(
        "INSERT INTO sf_install_history (app, entry) VALUES (?, ?)",
        app,
        JSON.stringify(entry),
      );
  }

  /** The App Host of one app, as the installer drives it. */
  #runtime(org: string, app: string): InstallRuntime {
    const host = (): DurableObjectStub<AppHostObject> =>
      this.env.SF_APP_HOST.get(this.env.SF_APP_HOST.idFromName(`${org}/${app}`));
    const databases = (release: Release) =>
      release.resources.filter((r) => r.kind === "database").map((r) => r.name);
    return {
      // An app has one database at most, named `main` (C2).
      restorePoint: async () => host().restorePoint(["main"]),
      restore: async (point) => host().restore(point as Record<string, RestorePoint>),
      serve: async (release) => {
        const sqls = release.migrations.map((m) => m.sql);
        const migrated = await host().configure({
          setup: {
            app: { id: release.appId, version: release.version },
            hostVersion: "forgeron-cloud",
            resources: release.resources.map((r) =>
              r.kind === "database" ? { ...r, migrations: sqls } : r,
            ),
            agreements: [],
            grants: Object.keys(release.permissions),
            integrity: "official",
          },
          migrations: Object.fromEntries(databases(release).map((name) => [name, sqls])),
          name: `${org}/${app}`,
          crons: release.crons,
        });
        const ran = Math.max(0, ...Object.values(migrated));
        return ran === 0 ? [] : release.migrations.slice(-ran).map((m) => m.name);
      },
    };
  }

  /**
   * Receives a sealed bundle (its files, as the control plane fetched them by digest) with what
   * its install package says, and installs it or keeps it waiting for an admin.
   */
  async install(
    files: Record<string, Uint8Array<ArrayBuffer>>,
    update: Update = {},
  ): Promise<InstallResult> {
    const map = new Map(Object.entries(files));
    let app: string;
    try {
      const manifest = JSON.parse(new TextDecoder().decode(map.get("manifest.json"))) as {
        app?: { id?: unknown };
      };
      app = String(manifest.app?.id ?? "");
    } catch {
      app = "";
    }
    if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(app))
      return { ok: false, code: "SF6003", message: "manifest.json has no app.id.", details: [] };
    const policy = () => {
      const org = this.#organization();
      return {
        root: org.root,
        revoked: new Set(org.revoked ?? []),
        organization: org.handle,
        developerMode: org.developerMode ?? false,
      };
    };
    return this.#installing(app, (installer, now) => installer.receive(map, update, policy(), now));
  }

  /** An admin approves the version of `app` waiting for more access. */
  approveInstall(app: string, by: string): Promise<InstallResult> {
    return this.#installing(app, (installer, now) => installer.approve(by, now));
  }

  /** An admin refuses the version of `app` waiting for more access. */
  declineInstall(app: string, by: string): Promise<InstallResult> {
    return this.#installing(app, async (installer, now) => {
      installer.decline(by, now);
      return { kind: "skipped" };
    });
  }

  /** Goes back to a kept version of `app` (C7 `rollback-request`). */
  rollbackInstall(
    app: string,
    to: string,
    restore: "code-only" | "before-migration" = "code-only",
  ): Promise<InstallResult> {
    return this.#installing(app, (installer, now) => installer.rollback(to, restore, now));
  }

  /** The versions of `app` this Organization keeps, and the one waiting. */
  installState(app: string): InstallState | null {
    const row = this.#rows("SELECT state FROM sf_install WHERE app = ?", app)[0];
    return row ? (JSON.parse(String(row[0])) as InstallState) : null;
  }

  /** What happened to `app`'s versions, oldest first. */
  installHistory(app: string): HistoryEntry[] {
    return this.#rows("SELECT entry FROM sf_install_history WHERE app = ? ORDER BY seq", app).map(
      (r) => JSON.parse(String(r[0])) as HistoryEntry,
    );
  }

  // --- signing in (C10): a code by mail, a passkey ---

  /** The person of a session token, for the sign-in's own pages; `null` when it does not hold. */
  whoIs(
    orgToken: string,
  ): { person: string; name: string; email: string; passkeys: number } | null {
    const org = this.#orgSession("token", sha256(orgToken));
    if (typeof org === "string") return null;
    const row = this.#rows("SELECT name, email FROM sf_person WHERE id = ?", org.person)[0];
    const passkeys = this.#rows("SELECT COUNT(*) FROM sf_passkey WHERE person = ?", org.person)[0];
    return {
      person: org.person,
      name: String(row?.[0] ?? ""),
      email: String(row?.[1] ?? ""),
      passkeys: Number(passkeys?.[0] ?? 0),
    };
  }

  /**
   * A code for an address, to send by mail. `null` when nothing is to be sent: nobody active has
   * this address, or it got too many codes this hour. The page says the same either way, so it
   * never tells who is a member.
   */
  requestCode(email: string): { to: string; name: string; code: string } | null {
    const address = email.trim().toLowerCase();
    const person = this.#rows(
      "SELECT name FROM sf_person WHERE email = ? AND active = 1",
      address,
    )[0];
    if (!person) return null;
    const now = nowSeconds();
    const previous = this.#rows(
      "SELECT window, sent FROM sf_sign_in_code WHERE email = ?",
      address,
    )[0];
    const fresh = !previous || now - Number(previous[0]) >= 3600;
    const window = fresh ? now : Number(previous[0]);
    const sent = fresh ? 1 : Number(previous[1]) + 1;
    if (sent > SIGN_IN_CODE.perHour) return null;
    const code = randomDigits(SIGN_IN_CODE.digits);
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO sf_sign_in_code (email, code, expires, attempts, window, sent)
       VALUES (?, ?, ?, 0, ?, ?)`,
      address,
      sha256(`${address}\n${code}`),
      now + SIGN_IN_CODE.seconds,
      window,
      sent,
    );
    return { to: address, name: String(person[0]), code };
  }

  /** Signs in with the code sent by mail: right, in time, within 5 tries, once. */
  signInWithCode(email: string, code: string): Opened | { ok: false; reason: SignInRefusal } {
    const address = email.trim().toLowerCase();
    const row = this.#rows(
      "SELECT code, expires, attempts FROM sf_sign_in_code WHERE email = ?",
      address,
    )[0];
    const wrong = { ok: false as const, reason: "wrong_code" as const };
    if (!row || Number(row[1]) <= nowSeconds() || Number(row[2]) >= SIGN_IN_CODE.attempts)
      return wrong;
    if (!sameText(String(row[0]), sha256(`${address}\n${code.trim()}`))) {
      this.ctx.storage.sql.exec(
        "UPDATE sf_sign_in_code SET attempts = attempts + 1 WHERE email = ?",
        address,
      );
      return wrong;
    }
    // Used: the code is gone, the hourly count stays.
    this.ctx.storage.sql.exec(
      "UPDATE sf_sign_in_code SET attempts = ?, expires = 0 WHERE email = ?",
      SIGN_IN_CODE.attempts,
      address,
    );
    const person = this.#rows(
      "SELECT id FROM sf_person WHERE email = ? AND active = 1",
      address,
    )[0];
    if (!person) return wrong;
    const opened = this.#open(String(person[0]), "email_code");
    return { ok: true, token: opened.token, expires: opened.expires };
  }

  #challenge(purpose: "sign-in" | "register", session: string | null): string {
    const challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    this.ctx.storage.sql.exec("DELETE FROM sf_challenge WHERE expires <= ?", nowSeconds());
    this.ctx.storage.sql.exec(
      "INSERT INTO sf_challenge (challenge, purpose, session, expires) VALUES (?, ?, ?, ?)",
      sha256(challenge),
      purpose,
      session,
      nowSeconds() + CHALLENGE_SECONDS,
    );
    return challenge;
  }

  /** Takes a challenge back, once: the session it was given to, or `null` when it is not one. */
  #redeem(
    clientDataJSON: string,
    purpose: "sign-in" | "register",
  ): { challenge: string; session: string | null } | null {
    const raw = fromBase64Url(clientDataJSON);
    if (!raw) return null;
    let challenge: unknown;
    try {
      challenge = (JSON.parse(new TextDecoder().decode(raw)) as { challenge?: unknown }).challenge;
    } catch {
      return null;
    }
    if (typeof challenge !== "string") return null;
    const hash = sha256(challenge);
    const row = this.#rows(
      "SELECT purpose, session, expires FROM sf_challenge WHERE challenge = ?",
      hash,
    )[0];
    this.ctx.storage.sql.exec("DELETE FROM sf_challenge WHERE challenge = ?", hash);
    if (!row || row[0] !== purpose || Number(row[2]) <= nowSeconds()) return null;
    return { challenge, session: row[1] === null ? null : String(row[1]) };
  }

  /** Options to sign in with a passkey: any passkey of the Organization may answer. */
  signInOptions(): PasskeyOptions {
    return { challenge: this.#challenge("sign-in", null), algorithms: ALGORITHMS };
  }

  /** Options to add a passkey, for the person of an Organization session. */
  registerOptions(orgToken: string): PasskeyOptions | null {
    const org = this.#orgSession("token", sha256(orgToken));
    if (typeof org === "string") return null;
    const row = this.#rows("SELECT name, email FROM sf_person WHERE id = ?", org.person)[0];
    return {
      challenge: this.#challenge("register", org.id),
      user: {
        id: toBase64Url(new TextEncoder().encode(org.person)),
        name: String(row?.[1] ?? ""),
        displayName: String(row?.[0] ?? ""),
      },
      exclude: this.#rows("SELECT id FROM sf_passkey WHERE person = ?", org.person).map((r) =>
        String(r[0]),
      ),
      algorithms: ALGORITHMS,
    };
  }

  /** Adds a passkey to the person of the session that asked for the options. */
  async registerPasskey(
    orgToken: string,
    credential: RegistrationResponse,
    at: RelyingParty,
  ): Promise<{ ok: true } | { ok: false; reason: SignInRefusal | Refusal }> {
    const org = this.#orgSession("token", sha256(orgToken));
    if (typeof org === "string") return { ok: false, reason: org };
    const taken = this.#redeem(credential?.response?.clientDataJSON ?? "", "register");
    if (!taken || taken.session !== org.id) return { ok: false, reason: "wrong_challenge" };
    const checked = await verifyRegistration(credential, { ...at, challenge: taken.challenge });
    if (!checked.ok) return checked;
    const { id, alg, jwk, counter } = checked.passkey;
    if (this.#rows("SELECT 1 FROM sf_passkey WHERE id = ?", id).length > 0)
      return { ok: false, reason: "malformed" };
    this.ctx.storage.sql.exec(
      `INSERT INTO sf_passkey (id, person, alg, jwk, counter, created) VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      org.person,
      alg,
      JSON.stringify(jwk),
      counter,
      nowSeconds(),
    );
    return { ok: true };
  }

  /** Signs in with a passkey the person registered. */
  async signInWithPasskey(
    credential: AssertionResponse,
    at: RelyingParty,
  ): Promise<Opened | { ok: false; reason: SignInRefusal }> {
    const taken = this.#redeem(credential?.response?.clientDataJSON ?? "", "sign-in");
    if (!taken) return { ok: false, reason: "wrong_challenge" };
    const row = this.#rows(
      `SELECT k.person, k.alg, k.jwk, k.counter FROM sf_passkey k
       JOIN sf_person p ON p.id = k.person WHERE k.id = ? AND p.active = 1`,
      String(credential?.id ?? ""),
    )[0];
    if (!row) return { ok: false, reason: "unknown_passkey" };
    const stored: StoredPasskey = {
      id: String(credential.id),
      alg: Number(row[1]) as StoredPasskey["alg"],
      jwk: JSON.parse(String(row[2])) as JsonWebKey,
      counter: Number(row[3]),
    };
    const checked = await verifyAssertion(credential, stored, {
      ...at,
      challenge: taken.challenge,
    });
    if (!checked.ok) return checked;
    this.ctx.storage.sql.exec(
      "UPDATE sf_passkey SET counter = ?, used = ? WHERE id = ?",
      checked.counter,
      nowSeconds(),
      stored.id,
    );
    const opened = this.#open(String(row[0]), "passkey");
    return { ok: true, token: opened.token, expires: opened.expires };
  }

  /** Signs out from an app's address: its Organization session ends, so every app session. */
  signOutFromApp(appToken: string, app: string): void {
    this.ctx.storage.sql.exec(
      `UPDATE sf_session SET revoked = 1 WHERE id =
         (SELECT parent FROM sf_app_session WHERE token = ? AND app = ?)`,
      sha256(appToken),
      app,
    );
  }
}

/** `n` digits, each as likely as the others (no modulo bias). */
function randomDigits(n: number): string {
  let out = "";
  while (out.length < n) {
    for (const byte of crypto.getRandomValues(new Uint8Array(n))) {
      if (byte < 250 && out.length < n) out += String(byte % 10);
    }
  }
  return out;
}

/** Compares two digests without stopping at the first difference. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
