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
  `CREATE TABLE IF NOT EXISTS sf_app (app TEXT PRIMARY KEY, access TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_grant (app TEXT NOT NULL, subject TEXT NOT NULL,
    grant_json TEXT NOT NULL, PRIMARY KEY (app, subject))`,
  `CREATE TABLE IF NOT EXISTS sf_session (id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE,
    person TEXT NOT NULL, created INTEGER NOT NULL, method TEXT NOT NULL,
    assured_at INTEGER NOT NULL, touched INTEGER NOT NULL, expires INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0)`,
];

/** Who a request comes from, for one app: what the front door hands the App Host and the app. */
export interface ResolvedPerson {
  kind: "user";
  id: string;
  session: string;
  /** The levels the person holds in this app, sorted (`ctx.person.levels`). */
  levels: string[];
  assurance: Assurance;
}

export type Resolution =
  | { ok: true; person: ResolvedPerson }
  | { ok: false; reason: SessionRefusal | "unknown_session" | "app_not_installed" };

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
  installApp(app: string, access: unknown): void {
    const sql = this.ctx.storage.sql;
    const known = this.#rows("SELECT 1 FROM sf_app WHERE app = ?", app).length > 0;
    sql.exec(
      "INSERT OR REPLACE INTO sf_app (app, access) VALUES (?, ?)",
      app,
      JSON.stringify(access ?? {}),
    );
    if (known) return;
    for (const [subject, grant] of Object.entries(AppAccess.fromManifest(access).defaultGrants()))
      if (grant) this.setGrant(app, subject, grant);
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

  /**
   * Who a session token is, for one app: the session must let its person in, the app must be
   * installed. A session in use has its end moved forward, at most hourly.
   */
  resolve(token: string, app: string): Resolution {
    const row = this.#rows(
      `SELECT s.id, s.person, s.created, s.method, s.assured_at, s.touched, s.expires, s.revoked,
         p.active FROM sf_session s JOIN sf_person p ON p.id = s.person WHERE s.token = ?`,
      sha256(token),
    )[0];
    if (!row) return { ok: false, reason: "unknown_session" };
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
    if (refusal !== null) return { ok: false, reason: refusal };
    const moved = touchSession(session, DEFAULT_SESSION_POLICY, now);
    if (moved !== null)
      this.ctx.storage.sql.exec(
        "UPDATE sf_session SET touched = ?, expires = ? WHERE id = ?",
        now,
        moved,
        id,
      );
    const found = this.#app(app);
    if (!found) return { ok: false, reason: "app_not_installed" };
    return {
      ok: true,
      person: {
        kind: "user",
        id: String(person),
        session: String(id),
        levels: found.access.levelsOf(subjectsOf(this.#teams(String(person))), found.grants),
        assurance: session.assurance,
      },
    };
  }
}
