/**
 * What one app may use on the instance that runs it: requests by minute, calls outside, mail
 * recipients and jobs by day, and what it keeps. The platform gives the ceilings, an admin sets
 * less for one app; the counts and the settings are in the host's own SQLite, so each instance
 * has its own. sf-host's `quotas.rs` does the same on a self-hosted server.
 */
import {
  hostError,
  quotaWindows,
  type HostError,
  type QuotaName,
  type QuotaView,
} from "@stackforge/contracts/host-api";

import type { SqlDriver } from "./driver.ts";
import { Failure } from "./failure.ts";
import { quotaRefusal as refusal, quotaText } from "./quota-text.ts";
import type { HostState } from "./state.ts";

export type QuotaLimits = Partial<Record<QuotaName, number | undefined>>;
/** The quotas counted by day, in the store. */
export type DailyQuota = "visits" | "http_calls" | "mail_recipients" | "jobs" | "compute_seconds";

export interface QuotaOptions {
  sql: SqlDriver;
  state: HostState;
  /** The time in milliseconds. */
  now(): number;
  /** The most each app may use here; a quota not named has no limit. */
  ceilings: QuotaLimits;
  /** An app an admin acts with: never limited, whatever is set. */
  exempt?: boolean;
  /** Told when the app has used 80 % of a quota, once a day at most for each. */
  nearly?(name: QuotaName, used: number, limit: number): void;
}

/** The host's own table: a backup leaves it out, as it says what holds on this instance. */
export const QUOTA_TABLE = "sf_quota";

/** `max`: the admin's setting. `used`, `counted_at`, `stale`: the bytes of files, as last counted. */
const SCHEMA = `CREATE TABLE IF NOT EXISTS sf_quota (name TEXT PRIMARY KEY, max INTEGER,
  used INTEGER, counted_at INTEGER, stale INTEGER NOT NULL DEFAULT 0)`;

const DAY = 86_400;
const NEARLY = 0.8;
/** What the count of the files does not know: nothing, a file replaced or deleted, or uploads. */
const STALE = { no: 0, changed: 1, uploads: 2 } as const;
/** Files sent to a signed address do not pass by the host: they are counted again after this. */
const UPLOADS_MS = 10 * 60_000;

/** What one network may ask in a minute at a public address. */
const VISITOR_REQUESTS = 120;

/** The requests of one second. */
interface Second {
  /** When (seconds) they have all left the minute. */
  until: number;
  all: number;
  /** Of them, those of visitors of a public address. */
  visitors: number;
  people: Map<string, number>;
}

export class Quotas {
  readonly #options: QuotaOptions;
  readonly #set = new Map<QuotaName, number>();
  /** The last minute: in memory, as writing each request down would cost more than serving it. */
  #minute: Second[] = [];
  /** Until when each quota was already told to be nearly used. */
  readonly #told = new Map<QuotaName, number>();

  constructor(options: QuotaOptions) {
    this.#options = options;
    options.sql.exec(SCHEMA);
    for (const [name, max] of options.sql.exec(
      "SELECT name, max FROM sf_quota WHERE max IS NOT NULL",
    ).rows)
      this.#set.set(String(name) as QuotaName, Number(max));
  }

  #ceiling(name: QuotaName): number | null {
    return this.#options.exempt === true ? null : (this.#options.ceilings[name] ?? null);
  }

  /** What applies to the app now; null without a limit. */
  limit(name: QuotaName): number | null {
    if (this.#options.exempt === true) return null;
    const all = [this.#ceiling(name), this.#set.get(name)].filter((n) => typeof n === "number");
    return all.length === 0 ? null : Math.min(...all);
  }

  /** An admin's setting for this app; null goes back to the ceiling. */
  set(name: QuotaName, limit: number | null): void {
    if (this.#options.exempt === true)
      throw new Failure(
        hostError("precondition_failed", "This app administers the others: it has no limit."),
      );
    const ceiling = this.#ceiling(name);
    if (limit !== null && ceiling !== null && limit > ceiling)
      throw new Failure(
        hostError(
          "precondition_failed",
          `The platform allows at most ${quotaText(name, ceiling)}.`,
        ),
      );
    // What the files take is counted again: nothing was added up without a limit.
    this.#options.sql.exec(
      `INSERT INTO sf_quota (name, max) VALUES (?, ?)
       ON CONFLICT (name) DO UPDATE SET max = excluded.max, counted_at = NULL`,
      [name, limit],
    );
    if (limit === null) this.#set.delete(name);
    else this.#set.set(name, limit);
    this.#told.delete(name);
    this.#options.state.clearRate(`host:nearly:${name}`);
  }

  // --- by minute ---

  /**
   * Counts one request of `person`, or says why it is refused. Visitors nobody signed in take half
   * of what the app may serve at most: the members keep the rest, whoever floods its public address.
   */
  request(person: string, visitor = false): HostError | null {
    const now = this.#options.now();
    this.#minute = this.#minute.filter((s) => s.until * 1000 > now);
    const checks = [
      ["requests_per_person", (s: Second) => s.people.get(person) ?? 0],
      ["requests", (s: Second) => (visitor ? s.visitors : s.all)],
      ["requests", (s: Second) => s.all],
    ] as const;
    for (const [i, [name, count]] of checks.entries()) {
      const whole = this.limit(name);
      if (whole === null) continue;
      const limit = !visitor
        ? whole
        : name === "requests_per_person"
          ? Math.min(whole, VISITOR_REQUESTS)
          : i === 1
            ? Math.ceil(whole / 2)
            : whole;
      let used = this.#minute.reduce((sum, s) => sum + count(s), 0);
      if (used < limit) {
        this.#nearly(name, used + 1);
        continue;
      }
      let until = now / 1000 + 60;
      for (const second of this.#minute) {
        used -= count(second);
        if (used < limit) {
          until = second.until;
          break;
        }
      }
      return refusal(name, limit, Math.max(1, Math.ceil(until - now / 1000)));
    }
    if (visitor) {
      const refused = this.#spend("visits", 1);
      if (refused !== null) return refused;
    }
    const until = Math.floor(now / 1000) + 61;
    let last = this.#minute.at(-1);
    if (last?.until !== until) {
      last = { until, all: 0, visitors: 0, people: new Map() };
      this.#minute.push(last);
    }
    last.all += 1;
    if (visitor) last.visitors += 1;
    last.people.set(person, (last.people.get(person) ?? 0) + 1);
    return null;
  }

  // --- by day ---

  /** Counts `n` more, or refuses them all with `rate_limited`. */
  take(name: DailyQuota, n = 1): void {
    const refused = this.#spend(name, n);
    if (refused !== null) throw new Failure(refused);
  }

  #spend(name: DailyQuota, n: number): HostError | null {
    const limit = this.limit(name);
    const { state } = this.#options;
    if (limit === null) {
      state.spendRate(`host:${name}`, n, DAY);
      return null;
    }
    const taken = state.takeRate({ key: `host:${name}`, max: limit, window_seconds: DAY }, n);
    if (!taken.allowed) return refusal(name, limit, taken.retry_after);
    this.#nearly(name, limit - taken.remaining);
    return null;
  }

  /** How many jobs the app may still be handed now. */
  jobsLeft(): number {
    const limit = this.limit("jobs");
    return limit === null
      ? Number.MAX_SAFE_INTEGER
      : Math.max(0, limit - this.#options.state.rateUsed("host:jobs"));
  }

  /** Counts jobs being handed over: there was room for them. */
  jobsHanded(n: number): void {
    if (n === 0) return;
    this.#options.state.spendRate("host:jobs", n, DAY);
    this.#nearly("jobs", this.#options.state.rateUsed("host:jobs"));
  }

  /** When (ms) jobs can be handed over again; null when they can now. */
  jobsAgain(): number | null {
    const limit = this.limit("jobs");
    if (limit === null || this.jobsLeft() > 0) return null;
    const wait = this.#options.state.rateWait("host:jobs", limit, 1, DAY);
    return this.#options.now() + wait * 1000;
  }

  /**
   * When (ms) a compute of `seconds` at most fits in what is left of the day; null when it does now.
   * One longer than the whole quota waits for all of it, and gets no more ({@link computeSeconds}).
   */
  computeAgain(seconds: number): number | null {
    const limit = this.limit("compute_seconds");
    if (limit === null) return null;
    const need = this.computeSeconds(seconds);
    const { state, now } = this.#options;
    if (need > 0 && state.rateUsed("host:compute_seconds") + need <= limit) return null;
    return now() + state.rateWait("host:compute_seconds", limit, Math.max(need, 1), DAY) * 1000;
  }

  /** How long a compute that asks for `seconds` may run: never more than the whole day's quota. */
  computeSeconds(seconds: number): number {
    return Math.min(seconds, this.limit("compute_seconds") ?? seconds);
  }

  /** Counts the seconds a compute took. */
  spendCompute(seconds: number): void {
    if (seconds === 0) return;
    this.#options.state.spendRate("host:compute_seconds", seconds, DAY);
    this.#nearly("compute_seconds", this.#options.state.rateUsed("host:compute_seconds"));
  }

  // --- what it keeps ---

  /** The databases take `bytes` now. */
  databaseSize(bytes: number): void {
    this.#nearly("database_bytes", bytes);
  }

  /**
   * Makes room for `bytes` more of files, or refuses with `too_large`. The host adds up what it
   * writes; `count` adds up what is really there, once a day and before a refusal. Without
   * `written`, the bytes come later: there must be room, and nothing is added up yet.
   */
  async files(bytes: number, count: () => Promise<number>, written = true): Promise<void> {
    if (this.limit("file_bytes") === null) return this.filesChanged(true);
    let used = await this.#filesUsed(count, false);
    if (used + bytes > (this.limit("file_bytes") ?? Infinity))
      used = await this.#filesUsed(count, true);
    const limit = this.limit("file_bytes");
    if (limit === null) return;
    if (used + bytes > limit) throw new Failure(refusal("file_bytes", limit));
    if (!written) return;
    this.#nearly("file_bytes", used + bytes);
    this.#options.sql.exec(
      `UPDATE sf_quota SET used = coalesce(used, 0) + ?, stale = max(stale, ${STALE.changed})
        WHERE name = 'file_bytes'`,
      [bytes],
    );
  }

  /** The app changed its files where the host does not add them up. */
  filesChanged(uploads = false): void {
    this.#options.sql.exec("UPDATE sf_quota SET stale = max(stale, ?) WHERE name = 'file_bytes'", [
      uploads ? STALE.uploads : STALE.changed,
    ]);
  }

  async #filesUsed(count: () => Promise<number>, exact: boolean): Promise<number> {
    const { sql } = this.#options;
    const row = sql.exec("SELECT used, counted_at, stale FROM sf_quota WHERE name = 'file_bytes'")
      .rows[0];
    const now = this.#options.now();
    if (row !== undefined && row[1] !== null && row[1] !== undefined) {
      const age = now - Number(row[1]);
      const stale = Number(row[2]);
      const old = age > DAY * 1000 || (stale === STALE.uploads && age > UPLOADS_MS);
      if (!old && !(exact && stale !== STALE.no)) return Number(row[0]);
    }
    const used = await count();
    sql.exec(
      `INSERT INTO sf_quota (name, used, counted_at) VALUES ('file_bytes', ?, ?)
       ON CONFLICT (name) DO UPDATE SET used = excluded.used, counted_at = excluded.counted_at,
         stale = ${STALE.no}`,
      [used, now],
    );
    return used;
  }

  // --- reading ---

  /** Every quota with what the app used of it. */
  async view(databases: number, count: () => Promise<number>): Promise<QuotaView[]> {
    const now = this.#options.now();
    const minute = this.#minute.filter((s) => s.until * 1000 > now);
    const people = new Map<string, number>();
    for (const second of minute)
      for (const [person, n] of second.people) people.set(person, (people.get(person) ?? 0) + n);
    const day = (name: DailyQuota) => this.#options.state.rateUsed(`host:${name}`);
    const used: Record<QuotaName, number> = {
      requests_per_person: Math.max(0, ...people.values()),
      requests: minute.reduce((sum, s) => sum + s.all, 0),
      visits: day("visits"),
      http_calls: day("http_calls"),
      mail_recipients: day("mail_recipients"),
      jobs: day("jobs"),
      compute_seconds: day("compute_seconds"),
      database_bytes: databases,
      file_bytes: await this.#filesUsed(count, true),
    };
    return (Object.keys(quotaWindows) as QuotaName[]).map((name) => ({
      name,
      limit: this.limit(name),
      ceiling: this.#ceiling(name),
      used: used[name],
      window_seconds: quotaWindows[name],
    }));
  }

  /** Tells once a day that the app has used most of a quota, before anything is refused. */
  #nearly(name: QuotaName, used: number): void {
    const { nearly, state } = this.#options;
    const limit = this.limit(name);
    if (nearly === undefined || limit === null || limit === 0 || used < limit * NEARLY) return;
    const now = this.#options.now();
    if ((this.#told.get(name) ?? 0) > now) return;
    const key = `host:nearly:${name}`;
    const first = state.takeRate({ key, max: 1, window_seconds: DAY });
    this.#told.set(name, now + (first.allowed ? DAY : first.retry_after) * 1000);
    if (first.allowed) nearly(name, used, limit);
  }
}
