/**
 * What the host keeps of each run of an app (a request, a job, a queue message): its log, what it
 * asked of the host, how long it took, and its errors grouped; and counters by minute and hour.
 * The host measures, the app only adds its own lines (`telemetry.write`). sf-host's `telemetry.rs`
 * keeps the same tables; `fixtures/telemetry/store.json` holds both to the same answers.
 */
import {
  TELEMETRY_LIMITS as LIMITS,
  type AppError,
  type ErrorGroup,
  type LogLevel,
  type LogLine,
  type MetricsFilter,
  type MetricsView,
  type RunDetail,
  type RunFilter,
  type RunKind,
  type RunPage,
  type RunView,
  type TelemetryBatch,
} from "@stackforge/contracts/host-api";

import { byteLength } from "./bytes.ts";
import { sha256 } from "./digest.ts";
import { scalar, type SqlCell, type SqlDriver, type SqlParam } from "./driver.ts";

/** Local to the runtime that wrote them: a backup leaves them out. */
export const TELEMETRY_TABLES = ["sf_run", "sf_error_group", "sf_metric"] as const;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sf_run (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
    at INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, person TEXT, ok INTEGER NOT NULL,
    level INTEGER NOT NULL, bytes INTEGER NOT NULL, body TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sf_run_at ON sf_run (at)`,
  `CREATE TABLE IF NOT EXISTS sf_error_group (fingerprint TEXT PRIMARY KEY, type TEXT NOT NULL,
    message TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, frame TEXT, count INTEGER NOT NULL,
    first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, first_version TEXT NOT NULL,
    last_version TEXT NOT NULL, last_run TEXT NOT NULL, stack TEXT)`,
  `CREATE TABLE IF NOT EXISTS sf_metric (step TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (step, at))`,
];

const DAY = 86_400_000;
const STEPS = { minute: 60_000, hour: 3_600_000 } as const;

/** How long, and how much, one app keeps. */
export const TELEMETRY_KEEP = {
  runs_ms: 14 * DAY,
  runs_bytes: 64 * 1_048_576,
  minutes_ms: 2 * DAY,
  hours_ms: 90 * DAY,
  errors_ms: 90 * DAY,
  errors: 500,
} as const;

/** Old rows are looked for at most this often, or once this much was written. */
const SWEEP_MS = STEPS.hour;
const SWEEP_BYTES = 8 * 1_048_576;
/** Runs held in memory: those going on, and those just ended that wait for their log. */
const HELD = 64;
/** The upper bounds of the histogram of durations; one more bucket takes the rest. */
const BOUNDS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000];
/** Different names kept in one minute or hour; past them, `other`. */
const NAMES = 200;
const LEVELS: LogLevel[] = ["debug", "info", "warn", "error"];

/** The parts of a field's name that say its value is not for a log. */
const HIDDEN = [
  "password",
  "passwd",
  "secret",
  "token",
  "authorization",
  "cookie",
  "api_key",
  "apikey",
  "api-key",
  "private_key",
];

/** What the host knows of a run when it starts it. */
export interface RunStart {
  id: string;
  kind: RunKind;
  name: string;
  path?: string | null;
  person?: string | null;
}

export interface RunEnd {
  /** The HTTP status, when the run has one. */
  status?: number | null;
  /** Whether it did its work; by default, a status under 500 and no error. */
  ok?: boolean;
  /** What the platform saw fail (the app stopped, no answer in time). */
  error?: AppError;
}

export interface HostCallSeen {
  op: string;
  target: string | null;
  /** When it started, in milliseconds. */
  at: number;
  ms: number;
  error: string | null;
  detail: string | null;
}

interface Run {
  id: string;
  /** In milliseconds. */
  at: number;
  kind: RunKind;
  name: string;
  path: string | null;
  person: string | null;
  version: string;
  status: number | null;
  ok: boolean;
  ms: number | null;
  dropped: number;
  bytes: number;
  error: { fingerprint: string; type: string; message: string } | null;
  stack: string | null;
  lines: LogLine[];
  calls: RunDetail["calls"];
  spans: RunDetail["spans"];
}

/** Runs, errors, the sum and the longest of their durations, and the histogram. */
type Load = [number, number, number, number, number[]];
interface Bucket {
  r: Record<string, Load>;
  c: Record<string, [number, number, number]>;
  u: Record<string, number>;
}

export interface TelemetryOptions {
  sql: SqlDriver;
  /** The time in milliseconds. */
  now(): number;
  /** The version of the app that runs. */
  version(): string;
  /** Runs `flush` a little later, so that a busy app writes its counters once a second. */
  later?(flush: () => void): void;
}

const iso = (ms: number): string => new Date(ms).toISOString().replace(".000Z", "Z");
const round = (ms: number): number => Math.round(ms * 10) / 10;
const text = (cell: SqlCell | undefined): string | null =>
  cell === null || cell === undefined ? null : String(cell);

/** What a request to an app is, from its path: names stay few, whatever a client asks for. */
export function runOfPath(path: string): { kind: RunKind; name: string } {
  if (path === "/mcp") return { kind: "mcp", name: "mcp" };
  if (path.startsWith("/api/")) {
    const name = path.slice("/api/".length);
    return { kind: "api", name: /^[a-z][A-Za-z0-9_.-]{0,99}$/.test(name) ? name : "unknown" };
  }
  return { kind: "request", name: "page" };
}

/** The first place in the app's code a stack names, or null. */
function frameOf(stack: string | undefined): string | null {
  for (const line of (stack ?? "").split("\n")) {
    const found = line.trim();
    if (found.startsWith("at ")) return found.slice(3).slice(0, 300);
  }
  return null;
}

/** Two messages that differ by an id or a number are the same error. */
const withoutIds = (message: string): string =>
  message.slice(0, 200).replace(/[A-Za-z0-9_-]+/g, (word) => (/[0-9]/.test(word) ? "#" : word));

/** The same type, in the same run, at the same function (else with the same message). */
function fingerprintOf(run: Run, error: AppError, frame: string | null): string {
  const at = frame?.replace(/^async /, "").split(" (");
  // An error of the framework (a refused statement) always comes from the same place in it: its
  // message says which one it is.
  const place =
    error.type !== "StackforgeError" && at !== undefined && at.length > 1 && at[0] !== "<anonymous>"
      ? `at ${at[0]}`
      : withoutIds(error.message);
  return sha256([error.type, run.kind, run.name, place].join("\n")).slice(7, 19);
}

const emptyLoad = (): Load => [0, 0, 0, 0, Array.from({ length: BOUNDS.length + 1 }, () => 0)];
const emptyBucket = (): Bucket => ({ r: {}, c: {}, u: {} });

function addLoad(into: Load, more: Load): void {
  into[0] += more[0];
  into[1] += more[1];
  into[2] += more[2];
  into[3] = Math.max(into[3], more[3]);
  more[4].forEach((n, i) => {
    into[4][i] = (into[4][i] ?? 0) + n;
  });
}

function merge(into: Bucket, more: Bucket): void {
  for (const [key, load] of Object.entries(more.r)) {
    const known =
      Object.hasOwn(into.r, key) || Object.keys(into.r).length < NAMES
        ? key
        : `${key.split("/")[0]}/other`;
    addLoad((into.r[known] ??= emptyLoad()), load);
  }
  for (const [op, [n, errors, ms]] of Object.entries(more.c)) {
    const sum = (into.c[op] ??= [0, 0, 0]);
    sum[0] += n;
    sum[1] += errors;
    sum[2] += ms;
  }
  for (const [name, n] of Object.entries(more.u)) {
    // `constructor` is a fine name for a counter: only the bucket's own names count.
    if (Object.hasOwn(into.u, name)) into.u[name] = (into.u[name] ?? 0) + n;
    else if (Object.keys(into.u).length < NAMES) into.u[name] = n;
  }
}

/** The duration under which a share `q` of the runs ended: the top of its bucket. */
function percentile([n, , , longest, buckets]: Load, q: number): number | null {
  if (n === 0) return null;
  let seen = 0;
  for (const [i, count] of buckets.entries()) {
    seen += count;
    if (seen >= Math.ceil(q * n)) return Math.min(BOUNDS[i] ?? longest, longest);
  }
  return longest;
}

const loadView = (load: Load) => ({
  runs: load[0],
  errors: load[1],
  p50: percentile(load, 0.5),
  p95: percentile(load, 0.95),
});

export class Telemetry {
  readonly #sql: SqlDriver;
  readonly #options: TelemetryOptions;
  readonly #held = new Map<string, Run>();
  /** Values the host gave the app from the Vault: never written in a log. */
  readonly #secrets = new Set<string>();
  readonly #pending = new Map<number, Bucket>();
  #waiting = false;
  #swept = 0;
  #written = 0;

  constructor(options: TelemetryOptions) {
    this.#sql = options.sql;
    this.#options = options;
    for (const statement of SCHEMA) this.#sql.exec(statement);
  }

  // --- what the host sees ---

  now(): number {
    return this.#options.now();
  }

  /** A run starts. */
  open(start: RunStart): void {
    this.#hold(this.#start(start));
  }

  /** A run ends, `ms` after it started: kept, counted, and its error grouped. */
  close(start: RunStart, end: RunEnd, ms: number): void {
    let run = this.#held.get(start.id) ?? this.#load(start.id);
    if (run === null) {
      // The host started again meanwhile: the run is known by its end only.
      run = this.#start(start);
      run.at -= ms;
    }
    // Counted once, even when the end is told twice.
    if (run.ms !== null) return;
    this.#hold(run);
    run.status = end.status ?? null;
    run.ms = round(ms);
    if (end.error !== undefined) this.#fail(run, end.error);
    run.ok = end.ok ?? ((end.status ?? 200) < 500 && run.error === null);
    const at = BOUNDS.findIndex((bound) => ms <= bound);
    const load = emptyLoad();
    load[0] = 1;
    load[1] = run.ok ? 0 : 1;
    load[2] = run.ms;
    load[3] = run.ms;
    load[4][at === -1 ? BOUNDS.length : at] = 1;
    this.#count({ r: { [`${run.kind}/${run.name}`]: load }, c: {}, u: {} });
    this.#save(run);
  }

  /** A call the app made to the host, in the run `id`. */
  call(id: string | undefined, seen: HostCallSeen): void {
    this.#count({
      r: {},
      c: { [seen.op]: [1, seen.error === null ? 0 : 1, round(seen.ms)] },
      u: {},
    });
    const run = id === undefined ? undefined : this.#held.get(id);
    if (run === undefined) return;
    if (run.calls.length >= LIMITS.run_calls) {
      run.dropped += 1;
      return;
    }
    run.calls.push({
      op: seen.op,
      target: seen.target,
      start: round(Math.max(0, seen.at - run.at)),
      ms: round(seen.ms),
      error: seen.error,
      detail: seen.detail === null ? null : this.#hide(seen.detail.slice(0, 200)),
    });
  }

  /** A secret the host gave the app: taken out of everything written from now on. */
  hide(secret: string): void {
    // A short one is a word: hiding it would only make the log unreadable.
    if (secret.length < 8) return;
    this.#secrets.add(secret);
    // As a multi-line key is often logged one line at a time.
    for (const line of secret.split("\n")) if (line.trim().length >= 16) this.#secrets.add(line);
  }

  // --- what the app says ---

  /** Adds what the app wrote to the run `id`; returns how much was left out. */
  write(id: string | undefined, batch: TelemetryBatch): number {
    const names = Object.entries(batch.counts);
    const counted = names.slice(0, LIMITS.counts);
    if (counted.length > 0) this.#count({ r: {}, c: {}, u: Object.fromEntries(counted) });
    let dropped = names.length - counted.length;
    if (id === undefined) return dropped + batch.lines.length + batch.spans.length;
    const known = this.#held.get(id) ?? this.#load(id);
    const run = known ?? this.#start({ id, kind: "request", name: "unknown" });
    this.#hold(run);
    for (const line of batch.lines) {
      const kept = this.#line(line);
      const bytes = byteLength(JSON.stringify(kept));
      if (run.lines.length >= LIMITS.run_lines || run.bytes + bytes > LIMITS.run_bytes) {
        dropped += 1;
        continue;
      }
      run.bytes += bytes;
      run.lines.push(kept);
    }
    for (const span of batch.spans) {
      if (run.spans.length >= LIMITS.run_spans) {
        dropped += 1;
        continue;
      }
      run.spans.push({
        name: this.#hide(span.name),
        start: round(Math.max(0, Date.parse(span.at) - run.at)),
        ms: round(span.ms),
        ok: span.ok,
      });
    }
    run.dropped += dropped;
    if (batch.error !== undefined && run.error === null) {
      this.#fail(run, batch.error);
      // Told after the end of a run that looked fine: it was not.
      if (run.ms !== null && run.ok) {
        run.ok = false;
        const load = emptyLoad();
        load[1] = 1;
        this.#count({ r: { [`${run.kind}/${run.name}`]: load }, c: {}, u: {} });
      }
    }
    // A run going on is written when it ends, and before that only once it lasts: `logs --follow`
    // shows a long job as it goes. One the host did not see start may never be told to end.
    if (known === null || run.ms !== null || this.#options.now() - run.at >= 2000) this.#save(run);
    // It has its log: no need to hold it any more.
    if (run.ms !== null) this.#held.delete(run.id);
    return dropped;
  }

  // --- reading ---

  search(filter: RunFilter): RunPage {
    const where: string[] = [];
    const params: SqlParam[] = [];
    const add = (sql: string, ...values: SqlParam[]) => {
      where.push(sql);
      params.push(...values);
    };
    if (filter.level !== undefined) add("level >= ?", LEVELS.indexOf(filter.level));
    if (filter.failed === true) add("ok = 0");
    if (filter.kind !== undefined) add("kind = ?", filter.kind);
    if (filter.name !== undefined) add("name = ?", filter.name);
    if (filter.person !== undefined) add("person = ?", filter.person);
    // The body is JSON: what is looked for is written as JSON writes it.
    if (filter.text !== undefined)
      add("instr(lower(body), lower(?)) > 0", JSON.stringify(filter.text).slice(1, -1));
    if (filter.since !== undefined) add("at >= ?", Date.parse(filter.since));
    if (filter.until !== undefined) add("at < ?", Date.parse(filter.until));
    if (filter.after !== undefined) add("seq > ?", filter.after);
    if (filter.before !== undefined) add("seq < ?", filter.before);
    const rows = this.#sql.exec(
      `SELECT seq, bytes, body FROM sf_run ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY seq ${filter.after === undefined ? "DESC" : "ASC"} LIMIT ?`,
      [...params, filter.limit + 1],
    ).rows;
    const runs: RunView[] = [];
    let bytes = 0;
    for (const [seq, size, body] of rows) {
      bytes += Number(size);
      if (runs.length >= filter.limit || (runs.length > 0 && bytes > LIMITS.page_bytes)) break;
      runs.push(view(Number(seq), JSON.parse(String(body)) as Run));
    }
    return { runs, more: runs.length < rows.length };
  }

  run(id: string): RunDetail | null {
    const row = this.#sql.exec("SELECT seq, body FROM sf_run WHERE id = ?", [id]).rows[0];
    if (row === undefined) return null;
    const run = JSON.parse(String(row[1])) as Run;
    return {
      run: view(Number(row[0]), run),
      calls: run.calls,
      spans: run.spans,
      stack: run.stack,
    };
  }

  metrics(filter: MetricsFilter): MetricsView {
    this.flush();
    const size = STEPS[filter.step];
    const now = this.#options.now();
    const from =
      filter.since === undefined
        ? now - (filter.step === "minute" ? STEPS.hour : DAY)
        : Date.parse(filter.since);
    const until = filter.until === undefined ? now + 1 : Date.parse(filter.until);
    const rows = this.#sql.exec(
      "SELECT at, body FROM sf_metric WHERE step = ? AND at >= ? AND at < ? ORDER BY at",
      [filter.step, Math.floor(from / size) * size, until],
    ).rows;
    const all = emptyBucket();
    const total = emptyLoad();
    const points = rows.map(([at, body]) => {
      const bucket = JSON.parse(String(body)) as Bucket;
      merge(all, bucket);
      const load = emptyLoad();
      for (const one of Object.values(bucket.r)) addLoad(load, one);
      addLoad(total, load);
      return { at: iso(Number(at)), ...loadView(load), counts: bucket.u };
    });
    const by =
      <T>(count: (item: T) => number, name: (item: T) => string) =>
      (a: T, b: T) =>
        count(b) - count(a) || (name(a) < name(b) ? -1 : 1);
    return {
      step: filter.step,
      points,
      total: loadView(total),
      names: Object.entries(all.r)
        .map(([key, load]) => {
          const at = key.indexOf("/");
          return {
            kind: key.slice(0, at) as RunKind,
            name: key.slice(at + 1),
            ...loadView(load),
          };
        })
        .sort(
          by(
            (n) => n.runs,
            (n) => `${n.kind}/${n.name}`,
          ),
        ),
      calls: Object.entries(all.c)
        .map(([op, [count, errors, ms]]) => ({ op, count, errors, ms: round(ms / count) }))
        .sort(
          by(
            (c) => c.count,
            (c) => c.op,
          ),
        ),
      counts: all.u,
    };
  }

  errors(): ErrorGroup[] {
    return this.#sql
      .exec(
        `SELECT fingerprint, type, message, kind, name, frame, count, first_at, last_at,
          first_version, last_version, last_run, stack
          FROM sf_error_group ORDER BY last_at DESC, fingerprint LIMIT 200`,
      )
      .rows.map((r) => ({
        fingerprint: String(r[0]),
        type: String(r[1]),
        message: String(r[2]),
        kind: String(r[3]) as RunKind,
        name: String(r[4]),
        frame: text(r[5]),
        count: Number(r[6]),
        first_at: iso(Number(r[7])),
        last_at: iso(Number(r[8])),
        first_version: String(r[9]),
        last_version: String(r[10]),
        last_run: String(r[11]),
        stack: text(r[12]),
      }));
  }

  /** Writes the counters waiting in memory. */
  flush(): void {
    this.#waiting = false;
    if (this.#pending.size === 0) return;
    const waiting = [...this.#pending];
    this.#pending.clear();
    this.#sql.transaction(() => {
      for (const [minute, bucket] of waiting) {
        this.#add("minute", minute, bucket);
        this.#add("hour", Math.floor(minute / STEPS.hour) * STEPS.hour, bucket);
      }
    });
  }

  // --- the store ---

  #start(start: RunStart): Run {
    return {
      id: start.id,
      at: this.#options.now(),
      kind: start.kind,
      name: start.name,
      path: start.path ?? null,
      person: start.person ?? null,
      version: this.#options.version(),
      status: null,
      ok: true,
      ms: null,
      dropped: 0,
      bytes: 0,
      error: null,
      stack: null,
      lines: [],
      calls: [],
      spans: [],
    };
  }

  /** Keeps a run at hand; the one untouched the longest leaves, written if it never ended. */
  #hold(run: Run): void {
    this.#held.delete(run.id);
    this.#held.set(run.id, run);
    if (this.#held.size <= HELD) return;
    const [id, oldest] = this.#held.entries().next().value as [string, Run];
    this.#held.delete(id);
    if (oldest.ms === null) this.#save(oldest);
  }

  #load(id: string): Run | null {
    const body = scalar(this.#sql.exec("SELECT body FROM sf_run WHERE id = ?", [id]));
    return body === null ? null : (JSON.parse(String(body)) as Run);
  }

  /** Writes a run, as the latest: whoever follows the log sees what was added to it. */
  #save(run: Run): void {
    const body = JSON.stringify(run);
    const bytes = byteLength(body);
    const level = Math.max(
      run.ok && run.error === null ? -1 : 3,
      ...run.lines.map((line) => LEVELS.indexOf(line.level)),
    );
    this.#sql.exec(
      `INSERT OR REPLACE INTO sf_run (id, at, kind, name, person, ok, level, bytes, body)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [run.id, run.at, run.kind, run.name, run.person, run.ok ? 1 : 0, level, bytes, body],
    );
    this.#written += bytes;
    if (this.#options.now() - this.#swept >= SWEEP_MS || this.#written >= SWEEP_BYTES)
      this.#sweep();
  }

  /** Groups an error with the same ones, and marks its run. */
  #fail(run: Run, raw: AppError): void {
    const error = {
      type: this.#hide(raw.type),
      message: this.#hide(raw.message),
      stack: raw.stack === undefined ? undefined : this.#hide(raw.stack),
    };
    const frame = frameOf(error.stack);
    const fingerprint = fingerprintOf(run, error as AppError, frame);
    run.error = { fingerprint, type: error.type, message: error.message };
    run.stack = error.stack ?? null;
    const now = this.#options.now();
    this.#sql.exec(
      `INSERT INTO sf_error_group (fingerprint, type, message, kind, name, frame, count, first_at,
          last_at, first_version, last_version, last_run, stack)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (fingerprint) DO UPDATE SET count = count + 1, message = excluded.message,
          frame = excluded.frame, last_at = excluded.last_at, last_version = excluded.last_version,
          last_run = excluded.last_run, stack = excluded.stack`,
      [
        fingerprint,
        error.type,
        error.message,
        run.kind,
        run.name,
        frame,
        now,
        now,
        run.version,
        run.version,
        run.id,
        run.stack,
      ],
    );
  }

  #count(more: Bucket): void {
    const minute = Math.floor(this.#options.now() / STEPS.minute) * STEPS.minute;
    let bucket = this.#pending.get(minute);
    if (bucket === undefined) this.#pending.set(minute, (bucket = emptyBucket()));
    merge(bucket, more);
    if (this.#waiting || this.#options.later === undefined) return;
    this.#waiting = true;
    this.#options.later(() => this.flush());
  }

  #add(step: string, at: number, more: Bucket): void {
    const known = scalar(
      this.#sql.exec("SELECT body FROM sf_metric WHERE step = ? AND at = ?", [step, at]),
    );
    const bucket = known === null ? emptyBucket() : (JSON.parse(String(known)) as Bucket);
    merge(bucket, more);
    this.#sql.exec("INSERT OR REPLACE INTO sf_metric (step, at, body) VALUES (?, ?, ?)", [
      step,
      at,
      JSON.stringify(bucket),
    ]);
  }

  /** Forgets what is too old, or too much. */
  #sweep(): void {
    const now = this.#options.now();
    this.#swept = now;
    this.#written = 0;
    const keep = TELEMETRY_KEEP;
    this.#sql.exec("DELETE FROM sf_run WHERE at < ?", [now - keep.runs_ms]);
    this.#sql.exec(
      `DELETE FROM sf_run WHERE seq <= (SELECT max(seq) FROM
        (SELECT seq, sum(bytes) OVER (ORDER BY seq DESC) AS total FROM sf_run) WHERE total > ?)`,
      [keep.runs_bytes],
    );
    this.#sql.exec("DELETE FROM sf_metric WHERE step = 'minute' AND at < ?", [
      now - keep.minutes_ms,
    ]);
    this.#sql.exec("DELETE FROM sf_metric WHERE step = 'hour' AND at < ?", [now - keep.hours_ms]);
    this.#sql.exec("DELETE FROM sf_error_group WHERE last_at < ?", [now - keep.errors_ms]);
    this.#sql.exec(
      `DELETE FROM sf_error_group WHERE fingerprint NOT IN
        (SELECT fingerprint FROM sf_error_group ORDER BY last_at DESC LIMIT ?)`,
      [keep.errors],
    );
  }

  // --- what never goes in a log ---

  #line(line: LogLine): LogLine {
    const kept: LogLine = { level: line.level, message: this.#hide(line.message), at: line.at };
    if (line.fields === undefined) return kept;
    const fields = this.#clean(line.fields) as NonNullable<LogLine["fields"]>;
    if (Object.keys(fields).length === 0) return kept;
    kept.fields =
      byteLength(JSON.stringify(fields)) > LIMITS.text_bytes ? { truncated: true } : fields;
    return kept;
  }

  #hide(value: string): string {
    let clean = value;
    for (const secret of this.#secrets) clean = clean.replaceAll(secret, "[secret]");
    return clean;
  }

  #clean(value: unknown, key = ""): unknown {
    if (typeof value === "string") {
      const name = key.toLowerCase();
      return HIDDEN.some((part) => name.includes(part)) ? "[hidden]" : this.#hide(value);
    }
    if (Array.isArray(value)) return value.map((item) => this.#clean(item, key));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.#clean(v, k)]));
  }
}

function view(cursor: number, run: Run): RunView {
  return {
    id: run.id,
    cursor,
    at: iso(run.at),
    kind: run.kind,
    name: run.name,
    path: run.path,
    person: run.person,
    version: run.version,
    status: run.status,
    ok: run.ok,
    ms: run.ms,
    lines: run.lines,
    dropped: run.dropped,
    error: run.error,
  };
}
