/**
 * The host's own state for one app (kv, blobs, queues, timers, durable steps, the
 * trace of mails), in SQLite tables of the host, never in a database the app can query.
 */
import {
  AI_LIMITS,
  hostError,
  limits,
  type MailStatus,
  type OpArgs,
  type OpResult,
} from "@stackforge/contracts/host-api";

import { byteLength, fromBase64, fromUtf8, toBase64, toBase64Url, utf8 } from "./bytes.ts";
import { Failure } from "./failure.ts";
import { Cron } from "./cron.ts";
import { md5Hex } from "./digest.ts";
import type { FileInfo, SentPart } from "./files.ts";
import { mailMoves, overallStatus, type MailChange, type MailNews } from "./mail-states.ts";
import { PartsLost, UploadLedger } from "./uploads.ts";
import { scalar, type SqlCell, type SqlDriver } from "./driver.ts";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sf_kv (resource TEXT NOT NULL, key TEXT NOT NULL, value BLOB NOT NULL,
    metadata TEXT, expires_at TEXT, PRIMARY KEY (resource, key))`,
  `CREATE INDEX IF NOT EXISTS sf_kv_expires ON sf_kv (expires_at) WHERE expires_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS sf_blob (resource TEXT NOT NULL, key TEXT NOT NULL, body BLOB NOT NULL,
    content_type TEXT, metadata TEXT NOT NULL, uploaded_at TEXT NOT NULL, etag TEXT NOT NULL,
    PRIMARY KEY (resource, key))`,
  `CREATE TABLE IF NOT EXISTS sf_upload_body (upload TEXT NOT NULL, part INTEGER NOT NULL,
    body BLOB NOT NULL, etag TEXT NOT NULL, PRIMARY KEY (upload, part))`,
  `CREATE TABLE IF NOT EXISTS sf_message (id TEXT PRIMARY KEY, queue TEXT NOT NULL, body TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, enqueued_at TEXT NOT NULL, visible_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_message_key (queue TEXT NOT NULL, key TEXT NOT NULL, id TEXT NOT NULL,
    at TEXT NOT NULL, PRIMARY KEY (queue, key))`,
  `CREATE TABLE IF NOT EXISTS sf_timer (resource TEXT NOT NULL, slot TEXT NOT NULL, id TEXT NOT NULL,
    key TEXT, run_at TEXT NOT NULL, payload TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (resource, slot))`,
  `CREATE TABLE IF NOT EXISTS sf_cron (name TEXT PRIMARY KEY, next_at TEXT NOT NULL,
    expression TEXT NOT NULL, timezone TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_step (job TEXT NOT NULL, run_id TEXT NOT NULL, step TEXT NOT NULL,
    value TEXT NOT NULL, PRIMARY KEY (job, run_id, step))`,
  // The trace of the mails for 30 days, never their content.
  `CREATE TABLE IF NOT EXISTS sf_mail (id TEXT PRIMARY KEY, at TEXT NOT NULL, key TEXT,
    subject TEXT NOT NULL, tag TEXT, thread TEXT)`,
  `CREATE INDEX IF NOT EXISTS sf_mail_by_key ON sf_mail (key, at)`,
  `CREATE INDEX IF NOT EXISTS sf_mail_at ON sf_mail (at)`,
  `CREATE TABLE IF NOT EXISTS sf_mail_to (mail TEXT NOT NULL, email TEXT NOT NULL, person TEXT,
    status TEXT NOT NULL, at TEXT NOT NULL, reason TEXT, PRIMARY KEY (mail, email))`,
  // The id of a mail that did not leave since its key had already sent `mail`.
  `CREATE TABLE IF NOT EXISTS sf_mail_alias (id TEXT PRIMARY KEY, mail TEXT NOT NULL)`,
  // The mails received in the last 30 days: what an answer to one needs, never their content.
  `CREATE TABLE IF NOT EXISTS sf_mail_in (id TEXT PRIMARY KEY, at TEXT NOT NULL, box TEXT NOT NULL,
    sender TEXT NOT NULL, message_id TEXT, refs TEXT)`,
  // The addresses of the subjects of the app. Backed up, unlike the traces: people have them.
  `CREATE TABLE IF NOT EXISTS sf_reply_address (secret TEXT PRIMARY KEY, box TEXT NOT NULL,
    thread TEXT NOT NULL, UNIQUE (box, thread))`,
  `CREATE TABLE IF NOT EXISTS sf_preference (person TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // `until`: when (ms) the calls counted in this row stop counting.
  `CREATE TABLE IF NOT EXISTS sf_rate (key TEXT NOT NULL, until INTEGER NOT NULL,
    calls INTEGER NOT NULL, PRIMARY KEY (key, until))`,
  `CREATE INDEX IF NOT EXISTS sf_rate_until ON sf_rate (until)`,
  // The answers of `ai.generate` that a key asks for again; `until` in ms.
  `CREATE TABLE IF NOT EXISTS sf_ai_answer (key TEXT PRIMARY KEY, digest TEXT NOT NULL,
    result TEXT NOT NULL, until INTEGER NOT NULL)`,
];

const AI_ANSWER_BYTES = 1_900_000;

const bytesOf = (cell: SqlCell): Uint8Array =>
  cell instanceof Uint8Array ? cell : new Uint8Array();
const text = (cell: SqlCell): string | null => (cell === null ? null : String(cell));
const json = <T>(cell: SqlCell): T | null =>
  cell === null ? null : (JSON.parse(String(cell)) as T);

/** Seconds added to an ISO timestamp, written without milliseconds as the contract writes them. */
const plusSeconds = (at: string, seconds: number): string =>
  new Date(Date.parse(at) + seconds * 1000).toISOString().replace(".000Z", "Z");

/** The etag of a file made of parts, as S3 and R2 give it: the MD5 of the parts' MD5s, and how many. */
function partsEtag(parts: SentPart[]): string {
  const digests = parts.flatMap((p) => (p.etag.match(/../g) ?? []).map((h) => parseInt(h, 16)));
  return `${md5Hex(Uint8Array.from(digests))}-${parts.length}`;
}

/** A timer, or a message, is given up after this many attempts (as sf-jobs does). */
export const MAX_TIMER_ATTEMPTS = 5;
/** How long a delivered message stays hidden before it comes back, unless acknowledged. */
export const LEASE_SECONDS = 30;
/**
 * A rate limit counts calls by slots of 1/60 of its window, and a slot counts until all its calls
 * have left the window: never more than `max` in any window, at the price of a wait longer by one
 * slot at most, and of 61 rows at most per key.
 */
const RATE_SLOTS = 60;
/** Two sends with the same dedup key within this window enqueue one message. */
const DEDUP_SECONDS = 86_400;

/** A message of a queue, as the host hands it to the app. */
export interface DueMessage {
  id: string;
  body: unknown;
  attempts: number;
  enqueued_at: string;
}

/** A timer whose time has come, as the host hands it to the app. */
export interface DueTimer {
  schedule: string;
  id: string;
  runAt: string;
  payload: unknown;
  attempts: number;
}

/** A cron of the manifest (`jobs`), as the host fires it. */
export interface CronJob {
  name: string;
  cron: string;
  timezone: string;
}

/** Each night, the SDK deletes what stayed long enough in the trash or the history of a table. */
export const NIGHTLY_CRON: CronJob = { name: "_sf.nightly", cron: "17 3 * * *", timezone: "UTC" };

/** A cron firing that is due: its run id is `<name>@<scheduledAt>`. */
export interface CronFire {
  name: string;
  scheduledAt: string;
}

/** The next firing of a cron strictly after `now`, or "" when there is none within 5 years. */
function nextFire(job: CronJob, now: string): string {
  const at = Cron.parse(job.cron).nextAfter(new Date(now), job.timezone);
  return at === null ? "" : at.toISOString().replace(".000Z", "Z");
}

/** A mail an app sent to one recipient, or received. */
export interface MailLogLine {
  direction: "sent" | "received";
  id: string;
  at: string;
  /** The recipient of a mail sent, the sender of one received. */
  email: string;
  /** What became of it (`MailStatus`), or `received`. */
  status: string;
  reason: string | null;
  /** Of a mail sent. */
  subject: string | null;
  /** The address a mail was received at. */
  box: string | null;
}

export interface StateClock {
  now(): string;
  nextId(prefix: string): string;
}

export class HostState {
  readonly #sql: SqlDriver;
  readonly #clock: StateClock;
  /** Which files are on their way in parts, and what arrived. */
  readonly uploads: UploadLedger;
  constructor(sql: SqlDriver, clock: StateClock) {
    this.#sql = sql;
    this.#clock = clock;
    this.uploads = new UploadLedger(sql);
    for (const statement of SCHEMA) sql.exec(statement);
  }

  // --- kv ---

  kv(op: string, resource: string, a: Record<string, unknown>): unknown {
    const now = this.#clock.now();
    const live = "(expires_at IS NULL OR expires_at > ?)";
    if (op === "kv.get") {
      const row = this.#sql.exec(
        `SELECT value, metadata, expires_at FROM sf_kv WHERE resource = ? AND key = ? AND ${live}`,
        [resource, a.key as string, now],
      ).rows[0];
      if (!row) return { value: null, metadata: null, expires_at: null };
      const value = bytesOf(row[0] ?? null);
      return {
        value: a.encoding === "base64" ? toBase64(value) : fromUtf8(value),
        metadata: json(row[1] ?? null),
        expires_at: text(row[2] ?? null),
      };
    }
    if (op === "kv.put") {
      const value =
        a.encoding === "base64" ? fromBase64(a.value as string) : utf8(a.value as string);
      if (value.length > limits.kv_value_bytes)
        throw new Failure(
          hostError("too_large", `A kv value holds at most ${limits.kv_value_bytes} bytes.`),
        );
      const expires =
        a.ttl_seconds !== undefined
          ? plusSeconds(now, a.ttl_seconds as number)
          : ((a.expires_at as string | undefined) ?? null);
      this.#sql.exec(
        `INSERT OR REPLACE INTO sf_kv (resource, key, value, metadata, expires_at) VALUES (?, ?, ?, ?, ?)`,
        [
          resource,
          a.key as string,
          value,
          a.metadata === undefined ? null : JSON.stringify(a.metadata),
          expires,
        ],
      );
      // What expired is no longer read; it goes a little at a time, with the writes.
      this.#sql.exec(
        `DELETE FROM sf_kv WHERE rowid IN
           (SELECT rowid FROM sf_kv WHERE expires_at <= ? ORDER BY expires_at LIMIT 20)`,
        [now],
      );
      return {};
    }
    if (op === "kv.delete") {
      this.#sql.exec("DELETE FROM sf_kv WHERE resource = ? AND key = ?", [
        resource,
        a.key as string,
      ]);
      return { deleted: Number(scalar(this.#sql.exec("SELECT changes()"))) > 0 };
    }
    // kv.list: keys after the cursor, in byte order, one more to know if a page follows.
    const after = a.cursor === null ? null : fromUtf8(fromBase64(a.cursor as string));
    const limit = a.limit as number;
    const rows = this.#sql.exec(
      `SELECT key, metadata, expires_at FROM sf_kv
       WHERE resource = ? AND substr(key, 1, length(?)) = ? AND ${live} ${after === null ? "" : "AND key > ?"}
       ORDER BY key LIMIT ?`,
      [
        resource,
        a.prefix as string,
        a.prefix as string,
        now,
        ...(after === null ? [] : [after]),
        limit + 1,
      ],
    ).rows;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      keys: page.map((row) => ({
        key: String(row[0]),
        metadata: json(row[1] ?? null),
        expires_at: text(row[2] ?? null),
      })),
      cursor: rows.length > limit && last ? toBase64Url(utf8(String(last[0]))) : null,
    };
  }

  // --- blobs ---

  /**
   * Takes the files that an older host kept in this SQLite, so that the object store holds them
   * now: removes and returns up to `limit` of them. Empty once everything has moved.
   */
  takeLegacyBlobs(limit: number): Array<{
    resource: string;
    key: string;
    body: Uint8Array;
    contentType: string | null;
    metadata: Record<string, string>;
    uploadedAt: string;
  }> {
    const rows = this.#sql.exec(
      `SELECT resource, key, body, content_type, metadata, uploaded_at FROM sf_blob LIMIT ?`,
      [limit],
    ).rows;
    return rows.map((row) => ({
      resource: String(row[0]),
      key: String(row[1]),
      body: bytesOf(row[2] ?? null),
      contentType: text(row[3] ?? null),
      metadata: json<Record<string, string>>(row[4] ?? null) ?? {},
      uploadedAt: String(row[5]),
    }));
  }

  /** The bytes of the files kept here. */
  blobBytes(): number {
    return Number(scalar(this.#sql.exec("SELECT coalesce(sum(length(body)), 0) FROM sf_blob")));
  }

  /** Forgets a legacy file once the object store has it. */
  dropLegacyBlob(resource: string, key: string): void {
    this.#sql.exec("DELETE FROM sf_blob WHERE resource = ? AND key = ?", [resource, key]);
  }

  nextId(prefix: string): string {
    return this.#clock.nextId(prefix);
  }

  /** The bytes of a file kept here; none when it does not exist. */
  blobBody(resource: string, key: string): Uint8Array {
    const row = this.#sql.exec("SELECT body FROM sf_blob WHERE resource = ? AND key = ?", [
      resource,
      key,
    ]).rows[0];
    return bytesOf(row?.[0] ?? null);
  }

  /** Writes a file here; null when a precondition is not met. */
  putBlob(
    resource: string,
    file: {
      key: string;
      body: Uint8Array;
      contentType: string | null;
      metadata: Record<string, string>;
      ifMatch?: string;
      ifNoneMatch?: "*";
      /** Of a file made of parts; otherwise the MD5 of its bytes. */
      etag?: string;
    },
  ): FileInfo | null {
    const { object } = this.blob("blob.head", resource, { key: file.key }) as {
      object: FileInfo | null;
    };
    if (file.ifNoneMatch === "*" && object !== null) return null;
    if (file.ifMatch !== undefined && object?.etag !== file.ifMatch) return null;
    const info: FileInfo = {
      key: file.key,
      size: file.body.length,
      etag: file.etag ?? md5Hex(file.body),
      content_type: file.contentType,
      uploaded_at: this.#clock.now(),
      metadata: file.metadata,
    };
    this.#sql.exec(
      `INSERT OR REPLACE INTO sf_blob
         (resource, key, body, content_type, metadata, uploaded_at, etag)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        resource,
        info.key,
        file.body,
        info.content_type,
        JSON.stringify(info.metadata),
        info.uploaded_at,
        info.etag,
      ],
    );
    return info;
  }

  // Uploads in parts, for a host without an object store: the parts wait in their own table.

  startUpload(
    resource: string,
    file: { key: string; contentType: string | null; metadata: Record<string, string> },
  ): string {
    return JSON.stringify([this.#clock.nextId("prt"), resource, file]);
  }

  putPart(upload: string, part: number, body: Uint8Array): string {
    const etag = md5Hex(body);
    this.#sql.exec(
      "INSERT OR REPLACE INTO sf_upload_body (upload, part, body, etag) VALUES (?, ?, ?, ?)",
      [upload, part, body, etag],
    );
    return etag;
  }

  finishUpload(resource: string, key: string, upload: string, parts: SentPart[]): FileInfo {
    const rows = this.#sql.exec(
      "SELECT part, body, etag FROM sf_upload_body WHERE upload = ? ORDER BY part",
      [upload],
    ).rows;
    if (rows.length === 0) throw new PartsLost(true);
    if (parts.some((p, i) => Number(rows[i]?.[0]) !== p.part || rows[i]?.[2] !== p.etag))
      throw new PartsLost(false);
    const bodies = rows.map((row) => bytesOf(row[1] ?? null));
    const body = new Uint8Array(bodies.reduce((size, b) => size + b.length, 0));
    let at = 0;
    for (const b of bodies) {
      body.set(b, at);
      at += b.length;
    }
    const [, , file] = JSON.parse(upload) as [
      string,
      string,
      { contentType: string | null; metadata: Record<string, string> },
    ];
    const info = this.putBlob(resource, { ...file, key, body, etag: partsEtag(parts) });
    if (info === null) throw new PartsLost(true);
    this.dropUpload(upload);
    return info;
  }

  dropUpload(upload: string): void {
    this.#sql.exec("DELETE FROM sf_upload_body WHERE upload = ?", [upload]);
  }

  /** `blob.head`, `blob.delete` and `blob.list` on the files kept here. */
  blob(op: string, resource: string, a: Record<string, unknown>): unknown {
    const key = a.key as string;
    const columns = "key, length(body), content_type, metadata, uploaded_at, etag";
    const describe = (row: SqlCell[]): FileInfo => ({
      key: String(row[0]),
      size: Number(row[1]),
      etag: String(row[5]),
      content_type: text(row[2] ?? null),
      uploaded_at: String(row[4]),
      metadata: json<Record<string, string>>(row[3] ?? null) ?? {},
    });
    const find = (k: string) =>
      this.#sql.exec(`SELECT ${columns} FROM sf_blob WHERE resource = ? AND key = ?`, [resource, k])
        .rows[0];
    if (op === "blob.head") {
      const row = find(key);
      return { object: row ? describe(row) : null };
    }
    if (op === "blob.delete") {
      let deleted = 0;
      for (const k of a.keys as string[]) {
        this.#sql.exec("DELETE FROM sf_blob WHERE resource = ? AND key = ?", [resource, k]);
        deleted += Number(scalar(this.#sql.exec("SELECT changes()")));
      }
      return { deleted };
    }
    // blob.list, with an optional delimiter that folds keys into common prefixes.
    const prefix = a.prefix as string;
    const delimiter = a.delimiter as string | undefined;
    const after = a.cursor === null ? null : fromUtf8(fromBase64(a.cursor as string));
    const rows = this.#sql.exec(
      `SELECT ${columns} FROM sf_blob
       WHERE resource = ? AND substr(key, 1, length(?)) = ? ${after === null ? "" : "AND key > ?"}
       ORDER BY key`,
      [resource, prefix, prefix, ...(after === null ? [] : [after])],
    ).rows;
    const objects: ReturnType<typeof describe>[] = [];
    const prefixes = new Set<string>();
    let last: string | null = null;
    let more = false;
    for (const row of rows) {
      if (objects.length + prefixes.size >= (a.limit as number)) {
        more = true;
        break;
      }
      const k = String(row[0]);
      const rest = k.slice(prefix.length);
      const cut = delimiter ? rest.indexOf(delimiter) : -1;
      if (delimiter && cut >= 0) prefixes.add(prefix + rest.slice(0, cut + delimiter.length));
      else objects.push(describe(row));
      last = k;
    }
    return {
      objects,
      prefixes: [...prefixes],
      cursor: more && last !== null ? toBase64Url(utf8(last)) : null,
    };
  }

  // --- queues ---

  send(queue: string, m: Record<string, unknown>): { message_id: string; deduplicated: boolean } {
    const body = JSON.stringify(m.body);
    if (body.length > limits.queue_message_bytes) {
      throw new Failure(
        hostError(
          "too_large",
          `A queue message holds at most ${limits.queue_message_bytes} bytes.`,
        ),
      );
    }
    const now = this.#clock.now();
    const dedup = m.dedup_key as string | undefined;
    if (dedup !== undefined) {
      this.#sql.exec("DELETE FROM sf_message_key WHERE julianday(at) <= julianday(?)", [
        plusSeconds(now, -DEDUP_SECONDS),
      ]);
      const known = scalar(
        this.#sql.exec("SELECT id FROM sf_message_key WHERE queue = ? AND key = ?", [queue, dedup]),
      );
      if (known !== null) return { message_id: String(known), deduplicated: true };
    }
    const id = this.#clock.nextId("msg");
    this.#sql.exec(
      "INSERT INTO sf_message (id, queue, body, enqueued_at, visible_at) VALUES (?, ?, ?, ?, ?)",
      [id, queue, body, now, plusSeconds(now, (m.delay_seconds as number | undefined) ?? 0)],
    );
    if (dedup !== undefined)
      this.#sql.exec("INSERT INTO sf_message_key (queue, key, id, at) VALUES (?, ?, ?, ?)", [
        queue,
        dedup,
        id,
        now,
      ]);
    return { message_id: id, deduplicated: false };
  }

  /**
   * The messages that are due, by queue, oldest first, `limit` at most. Each is hidden for
   * {@link LEASE_SECONDS}: one that is neither acknowledged nor retried comes back,
   * {@link MAX_TIMER_ATTEMPTS} times in all; `dropped` lists those given up now.
   */
  leaseMessages(
    now: string,
    limit = 100,
  ): { batches: Map<string, DueMessage[]>; dropped: { id: string; queue: string }[] } {
    const spent = "attempts >= ? AND julianday(visible_at) <= julianday(?)";
    const dropped = this.#sql
      .exec(`SELECT id, queue FROM sf_message WHERE ${spent}`, [MAX_TIMER_ATTEMPTS, now])
      .rows.map(([id, queue]) => ({ id: String(id), queue: String(queue) }));
    if (dropped.length > 0)
      this.#sql.exec(`DELETE FROM sf_message WHERE ${spent}`, [MAX_TIMER_ATTEMPTS, now]);
    const batches = new Map<string, DueMessage[]>();
    for (const [id, queue, body, attempts, at] of this.#sql.exec(
      `SELECT id, queue, body, attempts, enqueued_at FROM sf_message
       WHERE julianday(visible_at) <= julianday(?) ORDER BY julianday(visible_at), rowid LIMIT ?`,
      [now, limit],
    ).rows) {
      this.#sql.exec("UPDATE sf_message SET attempts = attempts + 1, visible_at = ? WHERE id = ?", [
        plusSeconds(now, LEASE_SECONDS),
        String(id),
      ]);
      const batch = batches.get(String(queue)) ?? [];
      batch.push({
        id: String(id),
        body: json<unknown>(body ?? null),
        attempts: Number(attempts) + 1,
        enqueued_at: String(at),
      });
      batches.set(String(queue), batch);
    }
    return { batches, dropped };
  }

  /** The app handled a message. */
  messageDone(id: string): void {
    this.#sql.exec("DELETE FROM sf_message WHERE id = ?", [id]);
  }

  /** The app asked for a message again in `seconds`. */
  messageRetry(id: string, now: string, seconds: number): void {
    this.#sql.exec("UPDATE sf_message SET visible_at = ? WHERE id = ?", [
      plusSeconds(now, Math.max(0, seconds)),
      id,
    ]);
  }

  // --- timers ---

  scheduleAt(resource: string, a: Record<string, unknown>): { id: string; replaced: boolean } {
    const key = (a.key as string | undefined) ?? null;
    const id = this.#clock.nextId("tmr");
    // A timer without key has a slot of its own, named after its id.
    const slot = key ?? `#${id}`;
    const replaced =
      key !== null &&
      scalar(
        this.#sql.exec("SELECT 1 FROM sf_timer WHERE resource = ? AND slot = ?", [resource, slot]),
      ) !== null;
    this.#sql.exec(
      `INSERT OR REPLACE INTO sf_timer (resource, slot, id, key, run_at, payload) VALUES (?, ?, ?, ?, ?, ?)`,
      [
        resource,
        slot,
        id,
        key,
        a.run_at as string,
        a.payload === undefined ? null : JSON.stringify(a.payload),
      ],
    );
    return { id, replaced };
  }

  scheduleCancel(resource: string, a: Record<string, unknown>): { cancelled: boolean } {
    const by = a.id !== undefined ? "id" : "key";
    this.#sql.exec(`DELETE FROM sf_timer WHERE resource = ? AND ${by} = ?`, [
      resource,
      (a.id ?? a.key) as string,
    ]);
    return { cancelled: Number(scalar(this.#sql.exec("SELECT changes()"))) > 0 };
  }

  /** The earliest message, timer or cron, for the host to set its alarm. */
  nextWake(): string | null {
    return text(
      scalar(
        this.#sql.exec(
          "SELECT min(at) FROM (SELECT min(run_at) AS at FROM sf_timer UNION ALL SELECT min(visible_at) FROM sf_message UNION ALL SELECT min(next_at) FROM sf_cron WHERE next_at <> '')",
        ),
      ),
    );
  }

  /**
   * The timers whose time has come. Each stays until {@link HostState.timerDone}: until then it
   * is hidden for a growing delay, so one that fails comes back, {@link MAX_TIMER_ATTEMPTS} times.
   */
  dueTimers(now: string, limit = Number.MAX_SAFE_INTEGER): DueTimer[] {
    this.#sql.exec("DELETE FROM sf_timer WHERE attempts >= ?", [MAX_TIMER_ATTEMPTS]);
    const due = this.#sql
      .exec(
        "SELECT resource, id, run_at, payload, attempts FROM sf_timer WHERE julianday(run_at) <= julianday(?) ORDER BY julianday(run_at), id LIMIT ?",
        [now, limit],
      )
      .rows.map(([schedule, id, runAt, payload, attempts]) => ({
        schedule: String(schedule),
        id: String(id),
        runAt: String(runAt),
        payload: json<unknown>(payload ?? null),
        attempts: Number(attempts),
      }));
    for (const timer of due) {
      const backoff = 10 * 2 ** Math.min(Math.max(timer.attempts, 0), 10);
      this.#sql.exec("UPDATE sf_timer SET attempts = attempts + 1, run_at = ? WHERE id = ?", [
        plusSeconds(now, backoff),
        timer.id,
      ]);
    }
    return due;
  }

  /** The app handled a timer. */
  timerDone(id: string): void {
    this.#sql.exec("DELETE FROM sf_timer WHERE id = ?", [id]);
  }

  /**
   * Keeps the crons of the manifest: one seen for the first time, or changed, starts from `now`
   * (no firing from before is made up); one no longer there is forgotten. Nothing fires here.
   */
  planCrons(now: string, jobs: CronJob[]): void {
    const names = jobs.map((j) => j.name);
    for (const row of this.#sql.exec("SELECT name FROM sf_cron").rows) {
      if (!names.includes(String(row[0])))
        this.#sql.exec("DELETE FROM sf_cron WHERE name = ?", [row[0] ?? null]);
    }
    for (const job of jobs) {
      const known = this.#sql.exec("SELECT expression, timezone FROM sf_cron WHERE name = ?", [
        job.name,
      ]).rows[0];
      if (known && known[0] === job.cron && known[1] === job.timezone) continue;
      this.#sql.exec(
        "INSERT OR REPLACE INTO sf_cron (name, next_at, expression, timezone) VALUES (?, ?, ?, ?)",
        [job.name, nextFire(job, now), job.cron, job.timezone],
      );
    }
  }

  /** The cron firings that are due: each comes back until {@link HostState.cronsFired}. */
  dueCrons(now: string, jobs: CronJob[]): CronFire[] {
    this.planCrons(now, jobs);
    return jobs.flatMap(({ name }) => {
      const at = text(scalar(this.#sql.exec("SELECT next_at FROM sf_cron WHERE name = ?", [name])));
      return at && Date.parse(at) <= Date.parse(now) ? [{ name, scheduledAt: at }] : [];
    });
  }

  /**
   * The app has these firings: each cron moves to its next time after `now`, so that those
   * missed while the host slept collapse into one.
   */
  cronsFired(fires: readonly CronFire[], now: string, jobs: CronJob[]): void {
    for (const { name } of fires) {
      const job = jobs.find((j) => j.name === name);
      if (job !== undefined)
        this.#sql.exec("UPDATE sf_cron SET next_at = ? WHERE name = ?", [nextFire(job, now), name]);
    }
  }

  // --- durable steps ---

  stepGet(job: string, a: Record<string, unknown>): { found: boolean; value: unknown } {
    const value = scalar(
      this.#sql.exec("SELECT value FROM sf_step WHERE job = ? AND run_id = ? AND step = ?", [
        job,
        a.run_id as string,
        a.step as string,
      ]),
    );
    return value === null ? { found: false, value: null } : { found: true, value: json(value) };
  }

  stepPut(job: string, a: Record<string, unknown>): { stored: boolean } {
    const value = JSON.stringify(a.value);
    if (byteLength(value) > limits.step_value_bytes) {
      throw new Failure(
        hostError("too_large", `A step value holds at most ${limits.step_value_bytes} bytes.`),
      );
    }
    // The first write wins: a step replayed after a crash keeps the value it had.
    this.#sql.exec("INSERT OR IGNORE INTO sf_step (job, run_id, step, value) VALUES (?, ?, ?, ?)", [
      job,
      a.run_id as string,
      a.step as string,
      value,
    ]);
    return { stored: Number(scalar(this.#sql.exec("SELECT changes()"))) > 0 };
  }

  // --- mails ---

  /** The mail that `id` names, or that `key` sent in the last 24 hours. */
  sentMail(id: string | undefined, key: string | undefined): string | null {
    if (id !== undefined) {
      const found = scalar(
        this.#sql.exec(
          `SELECT id FROM sf_mail WHERE id = ?
           UNION ALL SELECT mail FROM sf_mail_alias WHERE id = ? LIMIT 1`,
          [id, id],
        ),
      );
      if (found !== null) return String(found);
    }
    if (key === undefined) return null;
    const found = scalar(
      this.#sql.exec("SELECT id FROM sf_mail WHERE key = ? AND at >= ? ORDER BY at DESC LIMIT 1", [
        key,
        plusSeconds(this.#clock.now(), -86_400),
      ]),
    );
    if (found !== null && id !== undefined)
      this.#sql.exec("INSERT OR IGNORE INTO sf_mail_alias (id, mail) VALUES (?, ?)", [id, found]);
    return text(found);
  }

  /** Notes a mail the host took, `to` being its recipients once each. */
  addMail(
    mail: {
      id: string;
      key: string | null;
      subject: string;
      tag: string | null;
      thread: string | null;
    },
    to: { email: string; person: string | null }[],
    status: MailStatus,
  ): void {
    const now = this.#clock.now();
    const old = "(SELECT id FROM sf_mail WHERE at < ?)";
    const limit = [plusSeconds(now, -30 * 86_400)];
    this.#sql.exec(`DELETE FROM sf_mail_to WHERE mail IN ${old}`, limit);
    this.#sql.exec(`DELETE FROM sf_mail_alias WHERE mail IN ${old}`, limit);
    this.#sql.exec("DELETE FROM sf_mail WHERE at < ?", limit);
    this.#sql.exec(
      "INSERT INTO sf_mail (id, at, key, subject, tag, thread) VALUES (?, ?, ?, ?, ?, ?)",
      [mail.id, now, mail.key, mail.subject, mail.tag, mail.thread],
    );
    for (const { email, person } of to)
      this.#sql.exec(
        `INSERT OR IGNORE INTO sf_mail_to (mail, email, person, status, at) VALUES (?, ?, ?, ?, ?)`,
        [mail.id, email.toLowerCase(), person, status, now],
      );
  }

  /** What became of a mail (`email.get`); null when it is unknown. */
  mail(asked: string): OpResult<"email.get">["mail"] {
    const id = this.sentMail(asked, undefined);
    const row = this.#sql.exec("SELECT at, subject, tag, thread FROM sf_mail WHERE id = ?", [id])
      .rows[0];
    if (id === null || row === undefined) return null;
    const recipients = this.#sql
      .exec(
        "SELECT email, person, status, at, reason FROM sf_mail_to WHERE mail = ? ORDER BY rowid",
        [id],
      )
      .rows.map(([email, person, status, at, reason]) => ({
        ...(person === null ? { email: String(email) } : { person: String(person) }),
        status: String(status) as MailStatus,
        at: String(at),
        reason: text(reason ?? null),
      }));
    return {
      id,
      at: String(row[0]),
      subject: String(row[1]),
      tag: text(row[2] ?? null),
      thread: text(row[3] ?? null),
      status: overallStatus(recipients.map((r) => r.status)),
      recipients,
    };
  }

  /** What the provider's news change for the recipients of a mail, before `noteMail`. */
  mailChanges(id: string, news: MailNews): MailChange[] {
    const [mail] = this.#sql.exec("SELECT tag, thread FROM sf_mail WHERE id = ?", [id]).rows;
    if (mail === undefined) return [];
    const wanted = news.email?.toLowerCase();
    return this.#sql
      .exec("SELECT rowid, email, person, status FROM sf_mail_to WHERE mail = ? ORDER BY rowid", [
        id,
      ])
      .rows.flatMap(([row, address, person, status]) => {
        const email = String(address);
        if (wanted !== undefined && email !== wanted) return [];
        if (!mailMoves(String(status) as MailStatus, news.status)) return [];
        // The servers quote the address in what they answer: a person's stays unknown to the app.
        const reason =
          person === null || news.reason == null
            ? (news.reason ?? null)
            : news.reason.replace(
                new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
                "their address",
              );
        const move = {
          id,
          tag: text(mail[0] ?? null),
          thread: text(mail[1] ?? null),
          recipient: person === null ? { email } : { person: String(person) },
          status: news.status,
          reason: reason?.slice(0, 500) ?? null,
          at: this.#clock.now(),
        };
        return [{ row: Number(row), email, move }];
      });
  }

  /** Notes these changes, which `email.get` then tells. */
  noteMail(changes: readonly MailChange[]): void {
    for (const { row, move } of changes)
      this.#sql.exec("UPDATE sf_mail_to SET status = ?, at = ?, reason = ? WHERE rowid = ?", [
        move.status,
        move.at,
        move.reason,
        row,
      ]);
  }

  /** Notes a mail received; one that came again keeps its first date. */
  addReceived(mail: {
    id: string;
    box: string;
    sender: string;
    messageId: string | null;
    references: string | null;
  }): void {
    const now = this.#clock.now();
    this.#sql.exec("DELETE FROM sf_mail_in WHERE at < ?", [plusSeconds(now, -30 * 86_400)]);
    this.#sql.exec(
      `INSERT OR IGNORE INTO sf_mail_in (id, at, box, sender, message_id, refs)
        VALUES (?, ?, ?, ?, ?, ?)`,
      [mail.id, now, mail.box, mail.sender, mail.messageId, mail.references],
    );
  }

  /** The mails of the last 30 days, sent (a line for each recipient) and received, latest first. */
  mailLog(limit: number): MailLogLine[] {
    return this.#sql
      .exec(
        `SELECT 'sent', m.id, t.at, t.email, t.status, t.reason, m.subject, NULL
           FROM sf_mail_to t JOIN sf_mail m ON m.id = t.mail
         UNION ALL SELECT 'received', id, at, sender, 'received', NULL, NULL, box FROM sf_mail_in
         ORDER BY 3 DESC, 2, 4 LIMIT ?`,
        [limit],
      )
      .rows.map(([direction, id, at, email, status, reason, subject, box]) => ({
        direction: direction as MailLogLine["direction"],
        id: String(id),
        at: String(at),
        email: String(email),
        status: String(status),
        reason: reason === null ? null : String(reason),
        subject: subject === null ? null : String(subject),
        box: box === null ? null : String(box),
      }));
  }

  /** A mail received in the last 30 days, as an answer to it needs it; null when unknown. */
  received(
    id: string,
  ): { box: string; sender: string; messageId: string | null; references: string | null } | null {
    const [row] = this.#sql.exec(
      "SELECT box, sender, message_id, refs FROM sf_mail_in WHERE id = ?",
      [id],
    ).rows;
    return row === undefined
      ? null
      : {
          box: String(row[0]),
          sender: String(row[1]),
          messageId: text(row[2] ?? null),
          references: text(row[3] ?? null),
        };
  }

  /** The secret of the address of `thread` at `box`, the same each time. */
  replySecret(box: string, thread: string): string {
    // 100 bits, in letters and digits that a person can read out: nobody guesses one.
    const secret = Array.from(crypto.getRandomValues(new Uint8Array(20)), (n) =>
      "0123456789abcdefghjkmnpqrstvwxyz".charAt(n % 32),
    ).join("");
    this.#sql.exec(
      "INSERT OR IGNORE INTO sf_reply_address (secret, box, thread) VALUES (?, ?, ?)",
      [secret, box, thread],
    );
    return String(
      scalar(
        this.#sql.exec("SELECT secret FROM sf_reply_address WHERE box = ? AND thread = ?", [
          box,
          thread,
        ]),
      ),
    );
  }

  /** What the address of a secret stands for; null when nobody was given it. */
  repliedTo(secret: string): { box: string; thread: string } | null {
    const [row] = this.#sql.exec("SELECT box, thread FROM sf_reply_address WHERE secret = ?", [
      secret,
    ]).rows;
    return row === undefined ? null : { box: String(row[0]), thread: String(row[1]) };
  }

  /** A person's preferences for this app, as canonical JSON. */
  preferences(person: string): string | null {
    const row = this.#sql.exec(`SELECT value FROM sf_preference WHERE person = ?`, [person])
      .rows[0];
    return row ? text(row[0] ?? null) : null;
  }

  /** `null` forgets them. */
  setPreferences(person: string, value: string | null): void {
    if (value === null) {
      this.#sql.exec(`DELETE FROM sf_preference WHERE person = ?`, [person]);
    } else {
      this.#sql.exec(
        `INSERT INTO sf_preference (person, value) VALUES (?, ?)
         ON CONFLICT (person) DO UPDATE SET value = excluded.value`,
        [person, value],
      );
    }
  }

  // --- rate limits ---

  /** Counts `n` calls of `key`, unless more than `max` would then count in the window. */
  takeRate(a: OpArgs<"rate.take">, n = 1): OpResult<"rate.take"> {
    const used = this.rateUsed(a.key);
    if (used + n > a.max)
      return {
        allowed: false,
        remaining: Math.max(0, a.max - used),
        retry_after: this.rateWait(a.key, a.max, n, a.window_seconds),
      };
    this.spendRate(a.key, n, a.window_seconds);
    return { allowed: true, remaining: a.max - used - n, retry_after: 0 };
  }

  /** The calls of `key` that still count. */
  rateUsed(key: string): number {
    this.#sql.exec("DELETE FROM sf_rate WHERE until <= ?", [Date.parse(this.#clock.now())]);
    return Number(
      scalar(this.#sql.exec("SELECT coalesce(sum(calls), 0) FROM sf_rate WHERE key = ?", [key])),
    );
  }

  /** The seconds before `n` more calls of `key` fit under `max`: enough of the oldest have left. */
  rateWait(key: string, max: number, n: number, windowSeconds: number): number {
    const now = Date.parse(this.#clock.now());
    let used = this.rateUsed(key);
    for (const [until, calls] of this.#sql.exec(
      "SELECT until, calls FROM sf_rate WHERE key = ? ORDER BY until",
      [key],
    ).rows) {
      used -= Number(calls);
      if (used + n <= max) return Math.ceil((Number(until) - now) / 1000);
    }
    return windowSeconds;
  }

  /** Counts `n` calls of `key`, whatever its limit. */
  spendRate(key: string, n: number, windowSeconds: number): void {
    const now = Date.parse(this.#clock.now());
    const window = windowSeconds * 1000;
    const slot = Math.ceil(window / RATE_SLOTS);
    this.#sql.exec(
      `INSERT INTO sf_rate (key, until, calls) VALUES (?, ?, ?)
       ON CONFLICT (key, until) DO UPDATE SET calls = calls + excluded.calls`,
      [key, (Math.floor(now / slot) + 1) * slot + window, n],
    );
  }

  clearRate(key: string): void {
    this.#sql.exec("DELETE FROM sf_rate WHERE key = ?", [key]);
  }

  // --- answers of a model, by the key of the call ---

  aiAnswer(key: string): { digest: string; result: string } | null {
    this.#sql.exec("DELETE FROM sf_ai_answer WHERE until <= ?", [Date.parse(this.#clock.now())]);
    const row = this.#sql.exec("SELECT digest, result FROM sf_ai_answer WHERE key = ?", [key])
      .rows[0];
    return row === undefined ? null : { digest: String(row[0]), result: String(row[1]) };
  }

  /** One too large for a row (2 MB at most) is not kept: the call would be paid again. */
  rememberAiAnswer(key: string, digest: string, result: string): void {
    if (byteLength(result) > AI_ANSWER_BYTES) return;
    this.#sql.exec(
      "INSERT OR REPLACE INTO sf_ai_answer (key, digest, result, until) VALUES (?, ?, ?, ?)",
      [key, digest, result, Date.parse(this.#clock.now()) + AI_LIMITS.key_seconds * 1000],
    );
  }
}
