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
];

/** A handshake code lives 30 seconds and is used once (C10). */
const HANDOFF_SECONDS = 30;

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

export type Resolution = { ok: true; person: ResolvedPerson } | { ok: false; reason: Refusal };

/** An installed app, as the front door finds it from an address. */
export interface InstalledApp {
  app: string;
  slug: string;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

export class OrgHostObject extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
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
    const row = this.#rows("SELECT app, slug FROM sf_app WHERE slug = ?", slug)[0];
    return row ? { app: String(row[0]), slug: String(row[1]) } : null;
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
    return { session, token };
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
}
