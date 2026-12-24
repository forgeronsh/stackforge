/**
 * The Developer Program of Forgeron Cloud: who joined it, the apps on their profile, what they
 * submit to the Marketplace and what Forgeron decided. It lives in the control plane's database
 * (one place, read by every Organization); this module holds its tables and its rules,
 * `control.ts` the steps that build and seal a version.
 *
 * Steps 4 to 6 of an app's way out (the distribution levels Ely decided on Dec 20, 2026):
 *
 * - `stackforge publish` sends the source, sealed by the developer's device (their seal over
 *   the list of files: path, digest, size). The submission goes `uploading`, then `building`
 *   (built by Forgeron Cloud from that source and sealed by Forgeron, for every Organization),
 *   then `waiting-seal` (the developer's device seals the very bundle that was built), then
 *   `published`: a release on the developer's profile, private until they share it.
 * - On the profile an app is private (the developer's own Organizations), shared by link,
 *   public, or in the Marketplace. Visibility lives here, not in the seal: changing it never
 *   reseals the bundle.
 * - `stackforge submit` asks for the Marketplace: a public app's latest release goes `in-review`
 *   (the first version, or one that asks for a new permission), or is listed at once otherwise.
 *   A reviewer publishes it (T-200), asks for changes (T-4xx) or refuses it (T-5xx); the
 *   developer may withdraw it before (T-900).
 */
import { isReservedAppId } from "@stackforge/contracts/trust";

/** What the Marketplace shows of an app, read from its sealed manifest. */
export interface About {
  name: string;
  summary: string;
  permissions: { permission: string; level: string | null; why: string | null }[];
}

/** Who may install an app of a developer's profile. */
export type Visibility = "private" | "shared" | "public" | "marketplace";
export const VISIBILITIES: readonly Visibility[] = ["private", "shared", "public", "marketplace"];

/** What a submission asks for: a release on the profile, or a place in the Marketplace. */
export type Target = "profile" | "marketplace";

/**
 * Where a bundle was built. Releases of a profile are always built by Forgeron Cloud from the
 * source; a developer's own build (steps 2 and 3) never comes here.
 */
type Provenance = "forgeron-cloud" | "developer";

/**
 * The developer's seal over what they sent: their device signed the call that listed the source
 * files (`stackforge-call`, its method, path and body digest). Anyone with the device's public
 * key and the body (kept under `body`) can check it again.
 */
export interface DeveloperSeal {
  device: string;
  publicKey: string;
  at: string;
  signature: string;
  method: string;
  path: string;
  bodySha256: string;
}

export type SubmissionState =
  | "uploading"
  | "building"
  | "waiting-seal"
  | "in-review"
  | "published"
  | "changes-requested"
  | "rejected"
  | "withdrawn"
  | "failed";

/** The states a submission still moves from: one per app at a time. */
const OPEN_STATES: readonly SubmissionState[] = [
  "uploading",
  "building",
  "waiting-seal",
  "in-review",
];

/**
 * The decisions of a review, by code (the T-codes of the docs): 2xx publishes, 4xx asks for a
 * new version, 5xx refuses. T-900 is the developer's own withdrawal, never a reviewer's.
 */
export const DECISIONS = {
  "T-200": { outcome: "published", label: "Approved: listed in the Marketplace" },
  "T-400": { outcome: "changes-requested", label: "The listing is incomplete" },
  "T-401": { outcome: "changes-requested", label: "A permission is not explained" },
  "T-403": { outcome: "changes-requested", label: "The app does not work as described" },
  "T-500": { outcome: "rejected", label: "Against the Marketplace rules" },
  "T-510": { outcome: "rejected", label: "Unsafe for the Organizations that install it" },
  "T-520": { outcome: "rejected", label: "A copy of another app, or spam" },
} as const satisfies Record<string, { outcome: SubmissionState; label: string }>;
export type DecisionCode = keyof typeof DECISIONS;
export const WITHDRAWN = { code: "T-900", label: "Withdrawn by the developer" } as const;

export const isDecisionCode = (code: string): code is DecisionCode => code in DECISIONS;

/**
 * Who publishes: an account, or an Organization in the Developer Program (`org:<handle>:<owner>`).
 * The owner is part of it: an Organization made again by someone else under the same handle gets
 * nothing of what the first one published.
 */
export const organizationPublisher = ({ handle, owner }: { handle: string; owner: string }) =>
  `org:${handle}:${owner}`;

/** Whether `publisher` is an Organization. */
export const isOrganizationPublisher = (publisher: string) => publisher.startsWith("org:");

/** The account that answers for a publisher: itself, or the owner of the Organization. */
export const answersFor = (publisher: string) =>
  isOrganizationPublisher(publisher) ? (publisher.split(":")[2] ?? "") : publisher;

/** An account, or an Organization, that joined the Developer Program. */
export interface Developer {
  account: string;
  /** Its handle: the apps it publishes as a person start with it (`lea.todo`). */
  handle: string;
  /** The publisher's name the Marketplace shows. */
  name: string;
  joined: string;
}

/** A key for a CI job: it has bundles sealed, nothing else. The secret is never kept. */
export interface ServiceKey {
  id: string;
  account: string;
  name: string;
  created: string;
  expires: string;
  revoked: string | null;
  lastUsed: string | null;
}

export interface SourceFile {
  path: string;
  digest: string;
  size: number;
}

interface Decision {
  code: string;
  label: string;
  reason: string;
  by: string;
  at: string;
}

/** The statement a developer seals: Forgeron's own, in base64, and until when. */
interface Sealing {
  bundle: string;
  statement: string;
  expiresAt: string;
}

export interface Submission {
  id: string;
  /** Who publishes it: an account, or an Organization (`organizationPublisher`). */
  account: string;
  /** The account that sent it. */
  sender: string;
  target: Target;
  /** The publisher's handle, as the Marketplace shows it (`@lea`). */
  publisher: string;
  app: string;
  /** Known once it is built. */
  version: string | null;
  state: SubmissionState;
  /** What the developer says of this version, for the reviewer. */
  note: string;
  files: SourceFile[];
  missing: string[];
  build: string | null;
  digest: string | null;
  paths: string[];
  about: About | null;
  decision: Decision | null;
  error: string | null;
  /** The developer's seal over the source list (profile releases). */
  seal: DeveloperSeal | null;
  /** What the developer has to seal, while it waits for that. */
  sealing: Sealing | null;
  created: string;
  updated: string;
}

/** A version on a developer's profile: built by Forgeron Cloud, sealed by both. */
export interface Release {
  app: string;
  version: string;
  account: string;
  publisher: string;
  digest: string;
  paths: string[];
  about: About;
  submission: string;
  provenance: Provenance;
  seal: DeveloperSeal | null;
  published: string;
}

/** An app of a developer's profile and who may install it. */
export interface ProfileApp {
  app: string;
  account: string;
  publisher: string;
  visibility: Visibility;
  /** The secret of the share link, while shared (or more). */
  share: string | null;
  latest: string;
  updated: string;
}

/** A published version: the app as the Marketplace lists it. */
export interface Listing {
  app: string;
  publisher: string;
  version: string;
  digest: string;
  paths: string[];
  about: About;
  submission: string;
  published: string;
}

/** A developer's request to become a Partner: a richer profile, checked by Forgeron. */
export interface PartnerRequest {
  account: string;
  handle: string;
  name: string;
  state: "asking" | "partner" | "declined";
  note: string;
  reason: string;
  created: string;
  decided: string | null;
  by: string | null;
}

/** A bundle Forgeron sealed for a production, built by the developer. */
export interface Countersigned {
  digest: string;
  app: string;
  version: string;
  account: string;
  /** How the developer sent it: their workstation, CI, or a service key. */
  via: "workstation" | "ci" | "service-key";
  analysis: { analyzer: string; errors: number; warnings: number };
  logIndex: number | null;
  created: string;
}

const DEVELOPER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS service_key (id TEXT PRIMARY KEY, account TEXT NOT NULL,
    name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created TEXT NOT NULL, expires TEXT NOT NULL,
    revoked TEXT, last_used TEXT)`,
  `CREATE TABLE IF NOT EXISTS countersigned (digest TEXT PRIMARY KEY, app TEXT NOT NULL,
    version TEXT NOT NULL, account TEXT NOT NULL, via TEXT NOT NULL, analysis TEXT NOT NULL,
    log_index INTEGER, created TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS countersigned_account ON countersigned (account, created)",
  `CREATE TABLE IF NOT EXISTS partner_request (account TEXT PRIMARY KEY, state TEXT NOT NULL,
    note TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, decided TEXT,
    decided_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS developer (account TEXT PRIMARY KEY, handle TEXT NOT NULL,
    name TEXT NOT NULL, joined TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS submission (id TEXT PRIMARY KEY, account TEXT NOT NULL,
    publisher TEXT NOT NULL, app TEXT NOT NULL, version TEXT, state TEXT NOT NULL,
    note TEXT NOT NULL, files TEXT NOT NULL, missing TEXT NOT NULL, build TEXT, digest TEXT,
    paths TEXT NOT NULL DEFAULT '[]', about TEXT, decision TEXT, error TEXT,
    created TEXT NOT NULL, updated TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS submission_account ON submission (account, created)",
  "CREATE INDEX IF NOT EXISTS submission_app ON submission (app, state)",
  `CREATE TABLE IF NOT EXISTS listing (app TEXT PRIMARY KEY, publisher TEXT NOT NULL,
    version TEXT NOT NULL, digest TEXT NOT NULL, paths TEXT NOT NULL, about TEXT NOT NULL,
    submission TEXT NOT NULL, published TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS release (app TEXT NOT NULL, version TEXT NOT NULL,
    account TEXT NOT NULL, publisher TEXT NOT NULL, digest TEXT NOT NULL, paths TEXT NOT NULL,
    about TEXT NOT NULL, submission TEXT NOT NULL, provenance TEXT NOT NULL, seal TEXT,
    published TEXT NOT NULL, PRIMARY KEY (app, version))`,
  `CREATE TABLE IF NOT EXISTS profile_app (app TEXT PRIMARY KEY, account TEXT NOT NULL,
    publisher TEXT NOT NULL, visibility TEXT NOT NULL, share TEXT, latest TEXT NOT NULL,
    updated TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS profile_app_account ON profile_app (account, app)",
];

/** Columns added after the first tables reached production. */
const ADDED_COLUMNS: [table: string, column: string, definition: string][] = [
  ["submission", "target", "TEXT NOT NULL DEFAULT 'marketplace'"],
  ["submission", "seal", "TEXT"],
  ["submission", "sealing", "TEXT"],
  ["submission", "sender", "TEXT"],
];

/** The publisher's name: what a person reads, 1 to 80 characters. */
export const publisherName = (text: string): string | null => {
  const name = text.trim().replace(/\s+/g, " ");
  return name.length >= 1 && name.length <= 80 ? name : null;
};

/**
 * Whether the account `handle`, owning the Organizations `orgs`, may submit `app`: its id starts
 * with the account's handle (an app of a person) or one of its Organizations' (an app of a
 * company), and never with `forgeron.`, which is Official's.
 */
export function maySubmit(app: string, handle: string, orgs: readonly string[]): boolean {
  if (!/^[a-z][a-z0-9-]{0,38}\.[a-z][a-z0-9-]{0,62}$/.test(app) || isReservedAppId(app))
    return false;
  const [owner = ""] = app.split(".");
  return owner === handle || orgs.includes(owner);
}

type Row = Record<string, SqlStorageValue>;
const text = (v: SqlStorageValue) => (v === null ? null : String(v));
const parsed = <T>(v: SqlStorageValue, fallback: T): T =>
  v === null ? fallback : (JSON.parse(String(v)) as T);

function submissionOf(r: Row): Submission {
  return {
    id: String(r.id),
    account: String(r.account),
    sender: String(r.sender ?? r.account),
    target: (String(r.target ?? "marketplace") === "profile" ? "profile" : "marketplace") as Target,
    publisher: String(r.publisher),
    app: String(r.app),
    version: text(r.version ?? null),
    state: String(r.state) as SubmissionState,
    note: String(r.note),
    files: parsed(r.files ?? null, [] as SourceFile[]),
    missing: parsed(r.missing ?? null, [] as string[]),
    build: text(r.build ?? null),
    digest: text(r.digest ?? null),
    paths: parsed(r.paths ?? null, [] as string[]),
    about: parsed(r.about ?? null, null as About | null),
    decision: parsed(r.decision ?? null, null as Decision | null),
    error: text(r.error ?? null),
    seal: parsed(r.seal ?? null, null as DeveloperSeal | null),
    sealing: parsed(r.sealing ?? null, null as Sealing | null),
    created: String(r.created),
    updated: String(r.updated),
  };
}

function releaseOf(r: Row): Release {
  return {
    app: String(r.app),
    version: String(r.version),
    account: String(r.account),
    publisher: String(r.publisher),
    digest: String(r.digest),
    paths: parsed(r.paths ?? null, [] as string[]),
    about: parsed(r.about ?? null, { name: "", summary: "", permissions: [] } as About),
    submission: String(r.submission),
    provenance: String(r.provenance) === "developer" ? "developer" : "forgeron-cloud",
    seal: parsed(r.seal ?? null, null as DeveloperSeal | null),
    published: String(r.published),
  };
}

function profileAppOf(r: Row): ProfileApp {
  const visibility = String(r.visibility) as Visibility;
  return {
    app: String(r.app),
    account: String(r.account),
    publisher: String(r.publisher),
    visibility: VISIBILITIES.includes(visibility) ? visibility : "private",
    share: text(r.share ?? null),
    latest: String(r.latest),
    updated: String(r.updated),
  };
}

/**
 * Whether a version asks for nothing the listed one did not: the same permissions at the same
 * levels or fewer. Such a version of a Marketplace app is listed without a person reading it.
 */
export function asksNothingNew(next: About, listed: About): boolean {
  const had = new Set(listed.permissions.map((p) => `${p.permission}:${p.level ?? ""}`));
  return next.permissions.every((p) => had.has(`${p.permission}:${p.level ?? ""}`));
}

/** The tables of the Developer Program, in the control plane's SQLite. */
export class DeveloperStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
    for (const statement of DEVELOPER_SCHEMA) sql.exec(statement);
    for (const [table, column, definition] of ADDED_COLUMNS) {
      const has = sql
        .exec(`PRAGMA table_info(${table})`)
        .toArray()
        .some((c) => c.name === column);
      if (!has) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  developer(account: string): Developer | null {
    const r = this.#sql.exec("SELECT * FROM developer WHERE account = ?", account).toArray()[0];
    return r === undefined
      ? null
      : {
          account: String(r.account),
          handle: String(r.handle),
          name: String(r.name),
          joined: String(r.joined),
        };
  }

  /** Joins the program, or renames the publisher of an account that already did. */
  join(account: string, handle: string, name: string, now: string): Developer {
    this.#sql.exec(
      `INSERT INTO developer (account, handle, name, joined) VALUES (?, ?, ?, ?)
       ON CONFLICT (account) DO UPDATE SET name = excluded.name, handle = excluded.handle`,
      account,
      handle,
      name,
      now,
    );
    return this.developer(account) as Developer;
  }

  /**
   * An Organization that joins takes over what its owner published under its handle before.
   */
  adopt(organization: string, handle: string, owner: string): void {
    for (const table of ["submission", "release", "profile_app"])
      this.#sql.exec(
        `UPDATE ${table} SET account = ?, publisher = ?
         WHERE account = ? AND substr(app, 1, ?) = ?`,
        organization,
        handle,
        owner,
        handle.length + 1,
        `${handle}.`,
      );
    this.#sql.exec(
      "UPDATE listing SET publisher = ? WHERE app IN (SELECT app FROM profile_app WHERE account = ?)",
      handle,
      organization,
    );
  }

  /** Who publishes under `handle`, an Organization before a person of the same name. */
  publisherNamed(handle: string): string | null {
    const row = this.#sql
      .exec("SELECT account FROM developer WHERE handle = ? ORDER BY account DESC", handle)
      .toArray()[0];
    return row === undefined ? null : String(row.account);
  }

  /** The Organization is gone: its apps leave the Marketplace and the public pages. */
  retire(organization: string, now: string): void {
    this.#sql.exec(
      "DELETE FROM listing WHERE app IN (SELECT app FROM profile_app WHERE account = ?)",
      organization,
    );
    this.#sql.exec(
      "UPDATE profile_app SET visibility = 'private', share = NULL, updated = ? WHERE account = ?",
      now,
      organization,
    );
    this.#sql.exec("DELETE FROM developer WHERE account = ?", organization);
    this.#sql.exec("DELETE FROM partner_request WHERE account = ?", organization);
  }

  insert(s: Submission): void {
    this.#sql.exec(
      `INSERT INTO submission (id, account, sender, target, publisher, app, version, state, note, files,
        missing, build, digest, paths, about, decision, error, seal, created, updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      s.id,
      s.account,
      s.sender,
      s.target,
      s.publisher,
      s.app,
      s.version,
      s.state,
      s.note,
      JSON.stringify(s.files),
      JSON.stringify(s.missing),
      s.build,
      s.digest,
      JSON.stringify(s.paths),
      s.about === null ? null : JSON.stringify(s.about),
      s.decision === null ? null : JSON.stringify(s.decision),
      s.error,
      s.seal === null ? null : JSON.stringify(s.seal),
      s.created,
      s.updated,
    );
  }

  /** Changes some fields of a submission (JSON ones given as values). */
  update(
    id: string,
    fields: Partial<Omit<Submission, "id" | "account" | "sender" | "app" | "created" | "target">>,
    now: string,
  ): Submission | null {
    const json = new Set(["files", "missing", "paths", "about", "decision", "seal", "sealing"]);
    const names = Object.keys(fields);
    if (names.length > 0)
      this.#sql.exec(
        `UPDATE submission SET ${[...names, "updated"].map((n) => `${n} = ?`).join(", ")}
         WHERE id = ?`,
        ...names.map((n) => {
          const v = (fields as Record<string, unknown>)[n];
          return json.has(n) && v !== null ? JSON.stringify(v) : (v as SqlStorageValue);
        }),
        now,
        id,
      );
    return this.get(id);
  }

  get(id: string): Submission | null {
    const r = this.#sql.exec("SELECT * FROM submission WHERE id = ?", id).toArray()[0];
    return r === undefined ? null : submissionOf(r);
  }

  /** An account's submissions, newest first. */
  ofAccount(account: string, limit = 100): Submission[] {
    return this.#sql
      .exec(
        "SELECT * FROM submission WHERE account = ? ORDER BY created DESC, id DESC LIMIT ?",
        account,
        limit,
      )
      .toArray()
      .map(submissionOf);
  }

  /** The submissions still moving, oldest first. */
  open(): Submission[] {
    return this.#sql
      .exec(
        `SELECT * FROM submission WHERE state IN (${OPEN_STATES.map(() => "?").join(", ")})
         ORDER BY created, id`,
        ...OPEN_STATES,
      )
      .toArray()
      .map(submissionOf);
  }

  /** The decided ones, newest first: what reviewers did lately. */
  decided(limit = 50): Submission[] {
    return this.#sql
      .exec(
        "SELECT * FROM submission WHERE decision IS NOT NULL ORDER BY updated DESC LIMIT ?",
        limit,
      )
      .toArray()
      .map(submissionOf);
  }

  /** The submission of `app` for `target` still moving, if one is. */
  openOf(app: string, target: Target): Submission | null {
    return this.open().find((s) => s.app === app && s.target === target) ?? null;
  }

  /** Whether `version` of `app` is already on the profile. */
  taken(app: string, version: string): boolean {
    return (
      this.#sql
        .exec("SELECT 1 FROM release WHERE app = ? AND version = ? LIMIT 1", app, version)
        .toArray().length > 0
    );
  }

  /** Puts a built and sealed version on the profile; a new app there starts private. */
  release(r: Release): ProfileApp {
    this.#sql.exec(
      `INSERT INTO release (app, version, account, publisher, digest, paths, about, submission,
        provenance, seal, published) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.app,
      r.version,
      r.account,
      r.publisher,
      r.digest,
      JSON.stringify(r.paths),
      JSON.stringify(r.about),
      r.submission,
      r.provenance,
      r.seal === null ? null : JSON.stringify(r.seal),
      r.published,
    );
    this.#sql.exec(
      `INSERT INTO profile_app (app, account, publisher, visibility, share, latest, updated)
       VALUES (?, ?, ?, 'private', NULL, ?, ?)
       ON CONFLICT (app) DO UPDATE SET latest = excluded.latest, updated = excluded.updated`,
      r.app,
      r.account,
      r.publisher,
      r.version,
      r.published,
    );
    return this.profileApp(r.app) as ProfileApp;
  }

  /** The releases of an app, newest first. */
  releases(app: string): Release[] {
    return this.#sql
      .exec("SELECT * FROM release WHERE app = ? ORDER BY published DESC", app)
      .toArray()
      .map(releaseOf);
  }

  releaseOf(app: string, version: string): Release | null {
    const r = this.#sql
      .exec("SELECT * FROM release WHERE app = ? AND version = ?", app, version)
      .toArray()[0];
    return r === undefined ? null : releaseOf(r);
  }

  profileApp(app: string): ProfileApp | null {
    const r = this.#sql.exec("SELECT * FROM profile_app WHERE app = ?", app).toArray()[0];
    return r === undefined ? null : profileAppOf(r);
  }

  /** The apps on an account's profile, by id. */
  profileApps(account: string): ProfileApp[] {
    return this.#sql
      .exec("SELECT * FROM profile_app WHERE account = ? ORDER BY app", account)
      .toArray()
      .map(profileAppOf);
  }

  /** Sets who may install an app; `share` is the link's secret (kept, or a new one). */
  setVisibility(app: string, visibility: Visibility, share: string | null, now: string): void {
    this.#sql.exec(
      "UPDATE profile_app SET visibility = ?, share = ?, updated = ? WHERE app = ?",
      visibility,
      share,
      now,
      app,
    );
  }

  recordCountersigned(c: Countersigned): void {
    this.#sql.exec(
      `INSERT OR REPLACE INTO countersigned (digest, app, version, account, via, analysis,
        log_index, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      c.digest,
      c.app,
      c.version,
      c.account,
      c.via,
      JSON.stringify(c.analysis),
      c.logIndex,
      c.created,
    );
  }

  /** What an account had counter-signed, newest first. */
  countersignedOf(account: string): Countersigned[] {
    return this.#sql
      .exec(
        "SELECT * FROM countersigned WHERE account = ? ORDER BY created DESC LIMIT 100",
        account,
      )
      .toArray()
      .map((r) => ({
        digest: String(r.digest),
        app: String(r.app),
        version: String(r.version),
        account: String(r.account),
        via: String(r.via) as Countersigned["via"],
        analysis: parsed(r.analysis ?? null, {
          analyzer: "",
          errors: 0,
          warnings: 0,
        }),
        logIndex: r.log_index === null ? null : Number(r.log_index),
        created: String(r.created),
      }));
  }

  addServiceKey(k: ServiceKey, hash: string): void {
    this.#sql.exec(
      "INSERT INTO service_key (id, account, name, hash, created, expires) VALUES (?, ?, ?, ?, ?, ?)",
      k.id,
      k.account,
      k.name,
      hash,
      k.created,
      k.expires,
    );
  }

  serviceKeys(account: string): ServiceKey[] {
    return this.#sql
      .exec("SELECT * FROM service_key WHERE account = ? ORDER BY created DESC LIMIT 100", account)
      .toArray()
      .map(serviceKeyOf);
  }

  /** The key a secret's hash names, if it is neither revoked nor expired at `now`. */
  serviceKeyByHash(hash: string, now: string): ServiceKey | null {
    const row = this.#sql.exec("SELECT * FROM service_key WHERE hash = ?", hash).toArray()[0];
    if (row === undefined) return null;
    const key = serviceKeyOf(row);
    if (key.revoked !== null || key.expires <= now) return null;
    this.#sql.exec("UPDATE service_key SET last_used = ? WHERE id = ?", now, key.id);
    return key;
  }

  revokeServiceKey(account: string, id: string, now: string): boolean {
    const done = this.#sql.exec(
      "UPDATE service_key SET revoked = ? WHERE id = ? AND account = ? AND revoked IS NULL",
      now,
      id,
      account,
    );
    return done.rowsWritten > 0;
  }

  /** The account's request to become a Partner, `null` before it asks. */
  partner(account: string): PartnerRequest | null {
    return this.partnerRequests().find((p) => p.account === account) ?? null;
  }

  /** Every request, those waiting first. */
  partnerRequests(): PartnerRequest[] {
    return this.#sql
      .exec(
        `SELECT p.*, d.handle, d.name FROM partner_request p JOIN developer d ON d.account = p.account
         ORDER BY (p.state = 'asking') DESC, p.created`,
      )
      .toArray()
      .map((r) => ({
        account: String(r.account),
        handle: String(r.handle),
        name: String(r.name),
        state: String(r.state) as PartnerRequest["state"],
        note: String(r.note),
        reason: String(r.reason),
        created: String(r.created),
        decided: text(r.decided ?? null),
        by: text(r.decided_by ?? null),
      }));
  }

  /** The developer asks (again, after a refusal); a Partner stays one. */
  askPartner(account: string, note: string, now: string): void {
    this.#sql.exec(
      `INSERT INTO partner_request (account, state, note, created) VALUES (?, 'asking', ?, ?)
       ON CONFLICT (account) DO UPDATE SET state = 'asking', note = excluded.note,
         reason = '', created = excluded.created, decided = NULL, decided_by = NULL
       WHERE partner_request.state != 'partner'`,
      account,
      note,
      now,
    );
  }

  /** A Partner no longer is one. Whether it was. */
  endPartner(account: string, reason: string, by: string, now: string): boolean {
    return (
      this.#sql.exec(
        `UPDATE partner_request SET state = 'declined', reason = ?, decided = ?, decided_by = ?
         WHERE account = ? AND state = 'partner'`,
        reason,
        now,
        by,
        account,
      ).rowsWritten > 0
    );
  }

  decidePartner(account: string, partner: boolean, reason: string, by: string, now: string): void {
    this.#sql.exec(
      "UPDATE partner_request SET state = ?, reason = ?, decided = ?, decided_by = ? WHERE account = ?",
      partner ? "partner" : "declined",
      reason,
      now,
      by,
      account,
    );
  }

  /** Takes an app out of the Marketplace (its profile keeps it). */
  unlist(app: string): void {
    this.#sql.exec("DELETE FROM listing WHERE app = ?", app);
  }

  publish(listing: Listing): void {
    this.#sql.exec(
      `INSERT OR REPLACE INTO listing (app, publisher, version, digest, paths, about, submission,
        published) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      listing.app,
      listing.publisher,
      listing.version,
      listing.digest,
      JSON.stringify(listing.paths),
      JSON.stringify(listing.about),
      listing.submission,
      listing.published,
    );
  }

  listings(): Listing[] {
    return this.#sql
      .exec("SELECT * FROM listing ORDER BY app")
      .toArray()
      .map((r) => ({
        app: String(r.app),
        publisher: String(r.publisher),
        version: String(r.version),
        digest: String(r.digest),
        paths: parsed(r.paths ?? null, [] as string[]),
        about: parsed(r.about ?? null, { name: "", summary: "", permissions: [] } as About),
        submission: String(r.submission),
        published: String(r.published),
      }));
  }

  listing(app: string): Listing | null {
    return this.listings().find((l) => l.app === app) ?? null;
  }
}

function serviceKeyOf(r: Record<string, unknown>): ServiceKey {
  return {
    id: String(r.id),
    account: String(r.account),
    name: String(r.name),
    created: String(r.created),
    expires: String(r.expires),
    revoked: r.revoked === null || r.revoked === undefined ? null : String(r.revoked),
    lastUsed: r.last_used === null || r.last_used === undefined ? null : String(r.last_used),
  };
}
