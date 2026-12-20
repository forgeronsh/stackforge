/**
 * The Developer Program of Forgeron Cloud: who joined it, what they submit to the Marketplace,
 * and what Forgeron decided. It lives in the control plane's database (one place, read by every
 * Organization's Marketplace); this module holds its tables and its rules, `control.ts` the
 * steps that build and seal a submitted version.
 *
 * A submission goes `uploading` (the CLI sends the source files Forgeron Cloud lacks), then
 * `building` (built and sealed like any version, for every Organization: no `signedFor`), then
 * `in-review`. A reviewer of Forgeron then publishes it (T-200), asks for changes (T-4xx) or
 * refuses it (T-5xx); the developer may withdraw it before (T-900). A published version is the
 * app's listing in the Marketplace, until a newer one is published.
 */
import { isReservedAppId } from "@stackforge/contracts/trust";

/** What the Marketplace shows of an app, read from its sealed manifest. */
export interface About {
  name: string;
  summary: string;
  permissions: { permission: string; level: string | null; why: string | null }[];
}

export type SubmissionState =
  | "uploading"
  | "building"
  | "in-review"
  | "published"
  | "changes-requested"
  | "rejected"
  | "withdrawn"
  | "failed";

/** The states a submission still moves from: one per app at a time. */
const OPEN_STATES: readonly SubmissionState[] = ["uploading", "building", "in-review"];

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

/** An account that joined the Developer Program. */
export interface Developer {
  account: string;
  /** Its handle: the apps it publishes as a person start with it (`lea.todo`). */
  handle: string;
  /** The publisher's name the Marketplace shows. */
  name: string;
  joined: string;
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

export interface Submission {
  id: string;
  account: string;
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
  created: string;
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

const DEVELOPER_SCHEMA = [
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
    created: String(r.created),
    updated: String(r.updated),
  };
}

/** The tables of the Developer Program, in the control plane's SQLite. */
export class DeveloperStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
    for (const statement of DEVELOPER_SCHEMA) sql.exec(statement);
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

  insert(s: Submission): void {
    this.#sql.exec(
      `INSERT INTO submission (id, account, publisher, app, version, state, note, files, missing,
        build, digest, paths, about, decision, error, created, updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      s.id,
      s.account,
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
      s.created,
      s.updated,
    );
  }

  /** Changes some fields of a submission (JSON ones given as values). */
  update(
    id: string,
    fields: Partial<Omit<Submission, "id" | "account" | "app" | "created">>,
    now: string,
  ): Submission | null {
    const json = new Set(["files", "missing", "paths", "about", "decision"]);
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

  /** The submission of `app` still moving, if one is. */
  openOf(app: string): Submission | null {
    return this.open().find((s) => s.app === app) ?? null;
  }

  /** Whether `version` of `app` was published, or waits for its review. */
  taken(app: string, version: string, besides: string): boolean {
    return (
      this.#sql
        .exec(
          `SELECT 1 FROM submission WHERE app = ? AND version = ? AND id != ?
           AND state IN ('in-review', 'published') LIMIT 1`,
          app,
          version,
          besides,
        )
        .toArray().length > 0
    );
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
