/**
 * The domains of an Organization's own (`support.example.com`) that its apps answer at.
 *
 * One line in the Organization's DNS does it all: `support.example.com CNAME <code>.domains.<domain>`.
 * The code is the instance's alone, so the line both proves who the domain is of and brings its
 * requests here; Cloudflare for SaaS then makes the certificate. Whoever holds the line holds the
 * domain: nobody keeps one by asking for it first. A name whose CNAME cannot be seen (behind the
 * Organization's own Cloudflare) is proved by a TXT line instead.
 *
 * Every domain is looked at again, often while something is awaited and once a day after that.
 * One without its line for 30 days is forgotten, so that no name left behind serves an app.
 */
import { HOST_NAME, ofPlatform, type Domains, type Place } from "./address.ts";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
/** How long a domain is kept without its DNS line. */
const FORGOTTEN_AFTER = 30 * DAY;
/** The most domains an instance has: each one costs a certificate. */
const DOMAINS_MAX = 10;
/** The domains looked at in one ring of the alarm; the others wait for the next. */
const AT_ONCE = 20;

/**
 * - `waiting`: its DNS line is not there yet.
 * - `checking`: proved, its certificate is being made.
 * - `live`: people reach the app there.
 * - `broken`: it was live, and something is missing since; the app is back at its first address.
 */
type DomainState = "waiting" | "checking" | "live" | "broken";

/** A line to add to the Organization's DNS. */
interface DnsLine {
  type: "CNAME" | "TXT";
  name: string;
  value: string;
}

/** A domain as its owner sees it. */
export interface DomainView {
  host: string;
  app: string;
  state: DomainState;
  /** What is missing, for a person to act on; `null` when nothing is. */
  reason: string | null;
  /** Whether people are sent there from the app's other addresses, once it is live. */
  main: boolean;
  checkedAt: string | null;
  dns: DnsLine[];
}

/** One domain as its Organization's host holds it, to route and to send people to. */
export interface ServedDomain {
  host: string;
  app: string;
  /** The one the app's other addresses lead to: one at most for each app, always live. */
  main: boolean;
}

/** Reads the DNS: the values of `name`, none when it has none. Throws when nothing is known. */
export type Lookup = (name: string, type: "A" | "CNAME" | "TXT") => Promise<string[]>;

/** Where a name stands at Cloudflare for SaaS. */
export interface HostnameStatus {
  id: string;
  /** Whether its requests come here. */
  routed: boolean;
  /** Its certificate: served, on its way, or stopped. */
  certificate: "active" | "pending" | "stopped";
  errors: string[];
}

/** The names Cloudflare for SaaS serves from the platform's zone. */
export interface Hostnames {
  /** Asks for `host`, or for another try when it stopped. The same answer when it is there. */
  ensure(host: string): Promise<HostnameStatus>;
  /** Gone, or was never there. */
  remove(id: string): Promise<void>;
}

/** The DNS as Cloudflare's public resolver answers it, over HTTPS. */
export const publicDns: Lookup = async (name, type) => {
  const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`;
  const reply = await fetch(url, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!reply.ok) throw new Error(`the DNS answered ${reply.status}`);
  const { Status: status, Answer: answers = [] } = (await reply.json()) as {
    Status: number;
    Answer?: { type: number; data: string }[];
  };
  // 0: an answer; 3: no such name. Anything else says nothing about the name.
  if (status !== 0 && status !== 3) throw new Error(`the DNS answered with the error ${status}`);
  const wanted = { A: 1, CNAME: 5, TXT: 16 }[type];
  return answers.filter((a) => a.type === wanted).map((a) => dnsValue(a.data));
};

/** A TXT comes in quoted pieces, a name with its final dot. */
const dnsValue = (data: string) =>
  data.startsWith('"') ? data.slice(1, -1).replaceAll('" "', "") : data.replace(/\.$/, "");

/** Cloudflare's API v4, for the custom hostnames of one zone. */
export function cloudflareHostnames(
  zone: string,
  token: string,
  call: typeof fetch = (input, init) => fetch(input, init),
): Hostnames {
  // HTTP validation: Cloudflare answers it itself as soon as the requests come, and at renewals.
  const ssl = { method: "http", type: "dv", settings: { min_tls_version: "1.2" } };
  const ask = async (method: string, path: string, body?: unknown) => {
    const reply = await call(
      `https://api.cloudflare.com/client/v4/zones/${zone}/custom_hostnames${path}`,
      {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (method === "DELETE" && reply.status === 404) return null;
    const answer = (await reply.json()) as {
      success: boolean;
      result: unknown;
      errors?: { message: string }[];
    };
    if (!answer.success)
      throw new Error(
        `Cloudflare refused a custom hostname (${reply.status}): ${(answer.errors ?? []).map((e) => e.message).join("; ")}`,
      );
    return answer.result;
  };
  return {
    async ensure(host) {
      const [known] = (await ask(
        "GET",
        `?hostname=${encodeURIComponent(host)}`,
      )) as CustomHostname[];
      if (known === undefined)
        return statusOf((await ask("POST", "", { hostname: host, ssl })) as CustomHostname);
      const status = statusOf(known);
      const stopped = status.certificate === "stopped" || /^(?:moved|deleted)$/.test(known.status);
      return stopped
        ? statusOf((await ask("PATCH", `/${known.id}`, { ssl })) as CustomHostname)
        : status;
    },
    async remove(id) {
      await ask("DELETE", `/${id}`);
    },
  };
}

interface CustomHostname {
  id: string;
  status: string;
  verification_errors?: string[];
  ssl?: { status?: string; validation_errors?: { message?: string }[] } | null;
}

function statusOf({ id, status, verification_errors, ssl }: CustomHostname): HostnameStatus {
  const made = ssl?.status ?? "initializing";
  return {
    id,
    // `active_redeploying`: active, and a change is on its way to every place.
    routed: status.startsWith("active"),
    certificate:
      made === "active"
        ? "active"
        : /timed_out|expired|deleted|inactive/.test(made)
          ? "stopped"
          : "pending",
    errors: [
      ...(ssl?.validation_errors ?? []).flatMap((e) => e.message ?? []),
      ...(verification_errors ?? []),
    ],
  };
}

/** What is wrong with a certificate, for the one who holds the DNS. */
function certificateReason(host: string, { errors }: HostnameStatus): string {
  const said = errors.find((e) => !e.includes("does not CNAME"));
  if (said !== undefined && /\bCAA\b/.test(said))
    return `The CAA lines of the DNS above ${host} forbid its certificate: add one for \`pki.goog\` and one for \`letsencrypt.org\`, or remove them.`;
  return said === undefined
    ? "Its certificate is being made: this takes a few minutes."
    : `Its certificate is not made yet: ${said}`;
}

/** `Support.Example.com.` as the DNS writes it, or why it cannot be a domain of an app. */
export function domainName(
  given: string,
  platform: Domains,
): { ok: true; host: string } | { ok: false; message: string } {
  const refused = (message: string) => ({ ok: false, message }) as const;
  const text = given.trim().replace(/\.$/, "");
  let host = "";
  try {
    // An accented name in the letters the DNS knows (`xn--`).
    if (!/[\s/:@?#\\%]/.test(text)) host = new URL(`https://${text}`).hostname;
  } catch {
    // not a name
  }
  if (!HOST_NAME.test(host))
    return refused(`\`${given.slice(0, 100)}\` is not a domain, such as support.example.com.`);
  if (ofPlatform(host, platform))
    return refused(`\`${host}\` is Forgeron Cloud's own: give a domain of yours.`);
  if (host.split(".").length < 3)
    return refused(
      `\`${host}\` is a whole domain, which cannot have a CNAME line: use a name under it, such as app.${host}.`,
    );
  return { ok: true, host };
}

interface Row {
  host: string;
  address: string;
  app: string;
  state: DomainState;
  reason: string | null;
  main: boolean;
  /** Its id at Cloudflare. */
  hostname: string | null;
  /** When it came to its state, when it was last looked at, and since when its line is missing. */
  since: number;
  checked: number | null;
  missing: number | null;
}

/** How long before a domain is looked at again: often at first, once a day in the end. */
const pause = (row: Row) =>
  row.state === "live"
    ? DAY
    : Math.min(DAY, Math.max(MINUTE, ((row.checked ?? row.since) - row.since) / 4));

/** What the domains need of the platform. */
export interface DomainsReach {
  platform: Domains;
  /** `null`: this platform has no zone for the domains of others, so none can be added. */
  hostnames: Hostnames | null;
  dns: Lookup;
  /** Gives the instance at `address` every domain it answers at. */
  serve(address: string, domains: ServedDomain[]): Promise<void>;
  now?(): number;
}

type Refused = { ok: false; missing?: true; message: string };

/** The domains of every Organization, in the control plane's storage. */
export class OwnDomains {
  readonly #sql: SqlStorage;
  readonly #reach: DomainsReach;

  constructor(sql: SqlStorage, reach: DomainsReach) {
    this.#sql = sql;
    this.#reach = reach;
  }

  static create(sql: SqlStorage): void {
    sql.exec(`CREATE TABLE IF NOT EXISTS domain (host TEXT NOT NULL, address TEXT NOT NULL,
      app TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, main INTEGER NOT NULL, hostname TEXT,
      since INTEGER NOT NULL, checked INTEGER, missing INTEGER, PRIMARY KEY (host, address))`);
    // What an instance's DNS lines name; made again with the instance, never given twice.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS domain_code (address TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE)",
    );
    // The hostnames to take away from Cloudflare, until it said they are gone.
    sql.exec("CREATE TABLE IF NOT EXISTS domain_leaving (hostname TEXT PRIMARY KEY)");
  }

  get #now(): number {
    return this.#reach.now?.() ?? Date.now();
  }

  #rows(where: string, ...bound: (string | number)[]): Row[] {
    return this.#sql
      .exec(`SELECT * FROM domain WHERE ${where}`, ...bound)
      .toArray()
      .map((r) => ({
        host: String(r.host),
        address: String(r.address),
        app: String(r.app),
        state: r.state as DomainState,
        reason: r.reason === null ? null : String(r.reason),
        main: r.main === 1,
        hostname: r.hostname === null ? null : String(r.hostname),
        since: Number(r.since),
        checked: r.checked === null ? null : Number(r.checked),
        missing: r.missing === null ? null : Number(r.missing),
      }));
  }

  #row(address: string, host: string): Row | null {
    return this.#rows("address = ? AND host = ?", address, host)[0] ?? null;
  }

  /** The name the CNAME lines of an instance give. */
  #target(address: string): string {
    const known = this.#sql
      .exec("SELECT code FROM domain_code WHERE address = ?", address)
      .toArray()[0];
    let code = known === undefined ? "" : String(known.code);
    if (known === undefined) {
      const letters = "abcdefghijkmnpqrstuvwxyz23456789";
      code = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => letters[b % 32]).join(
        "",
      );
      this.#sql.exec("INSERT INTO domain_code (address, code) VALUES (?, ?)", address, code);
    }
    return `${code}.domains.${this.#reach.platform.domain}`;
  }

  #view(row: Row): DomainView {
    return {
      host: row.host,
      app: row.app,
      state: row.state,
      reason: row.reason,
      main: row.main,
      checkedAt: row.checked === null ? null : new Date(row.checked).toISOString(),
      dns: [{ type: "CNAME", name: row.host, value: this.#target(row.address) }],
    };
  }

  list(address: string): DomainView[] {
    return this.#rows("address = ? ORDER BY app, main DESC, host", address).map((r) =>
      this.#view(r),
    );
  }

  /** Notes a domain for an app; what it needs of the DNS is in the answer. */
  add(
    address: string,
    app: string,
    given: string,
  ): { ok: true; host: string; added: boolean } | Refused {
    if (this.#reach.hostnames === null)
      return { ok: false, message: "Forgeron Cloud does not take domains of your own yet." };
    const named = domainName(given, this.#reach.platform);
    if (!named.ok) return named;
    const { host } = named;
    const known = this.#row(address, host);
    if (known !== null)
      return known.app === app
        ? { ok: true, host, added: false }
        : {
            ok: false,
            message: `${host} is the domain of ${known.app} already: remove it there first.`,
          };
    const mine = this.#rows("address = ?", address);
    if (mine.length >= DOMAINS_MAX)
      return {
        ok: false,
        message: `An instance has ${DOMAINS_MAX} domains at most: remove one first.`,
      };
    const now = this.#now;
    this.#sql.exec(
      `INSERT INTO domain (host, address, app, state, main, since, missing)
       VALUES (?, ?, ?, 'waiting', ?, ?, ?)`,
      host,
      address,
      app,
      mine.some((r) => r.app === app && r.main) ? 0 : 1,
      now,
      now,
    );
    return { ok: true, host, added: true };
  }

  /** Looks at a domain now, and tells its instance what changed. */
  async check(address: string, host: string): Promise<DomainView | null> {
    const before = this.#row(address, host);
    if (before === null) return null;
    await this.#look(before);
    await this.#serve(address);
    const row = this.#row(address, host);
    return row === null ? null : this.#view(row);
  }

  /** Sends people to `host` from the app's other addresses, as soon as it is live. */
  async primary(address: string, host: string): Promise<{ app: string } | null> {
    const row = this.#row(address, host);
    if (row === null) return null;
    this.#sql.exec(
      "UPDATE domain SET main = (host = ?) WHERE address = ? AND app = ?",
      host,
      address,
      row.app,
    );
    await this.#serve(address);
    return { app: row.app };
  }

  async remove(address: string, host: string): Promise<{ app: string } | null> {
    const row = this.#row(address, host);
    if (row === null) return null;
    this.#drop(row);
    await this.#serve(address);
    await this.#sweep();
    return { app: row.app };
  }

  /** An instance is deleted: its domains go with it, and its code, which no other gets. */
  async forget(address: string): Promise<void> {
    for (const row of this.#rows("address = ?", address)) this.#drop(row);
    this.#sql.exec("DELETE FROM domain_code WHERE address = ?", address);
    await this.#sweep();
  }

  /** The instance that answers at `host`: the one that proved it holds the name. */
  at(host: string): string | null {
    return this.#holder(host)?.address ?? null;
  }

  #holder(host: string): Row | null {
    return this.#rows("host = ? AND state <> 'waiting'", host)[0] ?? null;
  }

  #drop(row: Row): void {
    this.#sql.exec("DELETE FROM domain WHERE host = ? AND address = ?", row.host, row.address);
    if (row.hostname !== null) this.#leave(row.hostname);
    // Another of the app's domains takes its place.
    if (row.main)
      this.#sql.exec(
        `UPDATE domain SET main = 1 WHERE rowid = (SELECT rowid FROM domain
           WHERE address = ? AND app = ? ORDER BY state = 'live' DESC, since LIMIT 1)`,
        row.address,
        row.app,
      );
  }

  #leave(hostname: string): void {
    this.#sql.exec("INSERT OR IGNORE INTO domain_leaving (hostname) VALUES (?)", hostname);
  }

  /** Takes from Cloudflare the names that left; those it did not take are tried again. */
  async #sweep(): Promise<void> {
    const { hostnames } = this.#reach;
    if (hostnames === null) return;
    for (const { hostname } of this.#sql.exec("SELECT hostname FROM domain_leaving").toArray())
      try {
        await hostnames.remove(String(hostname));
        this.#sql.exec("DELETE FROM domain_leaving WHERE hostname = ?", String(hostname));
      } catch (error) {
        console.error(JSON.stringify({ domains: "not removed", error: String(error) }));
      }
  }

  async #serve(address: string): Promise<void> {
    const rows = this.#rows("address = ? AND state <> 'waiting' ORDER BY since", address);
    const main = new Map<string, string>();
    for (const r of rows.filter((r) => r.state === "live"))
      if (r.main || !main.has(r.app)) main.set(r.app, r.host);
    await this.#reach.serve(
      address,
      rows.map(({ host, app }) => ({ host, app, main: main.get(app) === host })),
    );
  }

  /** Whether the DNS says `host` is the instance's; else what is missing. */
  async #proved(
    host: string,
    address: string,
  ): Promise<{ proved: true } | { proved: false; reason: string }> {
    const { dns } = this.#reach;
    const target = this.#target(address);
    const names = (await dns(host, "CNAME")).map((n) => n.toLowerCase());
    if (names.includes(target)) return { proved: true };
    if ((await dns(`_forgeron.${host}`, "TXT")).includes(target)) return { proved: true };
    const [other] = names;
    if (other !== undefined)
      return {
        proved: false,
        reason: `The CNAME line of ${host} gives ${other}: make it give ${target}.`,
      };
    if ((await dns(host, "A")).length > 0)
      return {
        proved: false,
        reason: `${host} answers elsewhere: replace its lines by the CNAME to ${target}. If they are behind your own Cloudflare, also add the line \`_forgeron.${host} TXT ${target}\`.`,
      };
    return { proved: false, reason: `${host} has no CNAME line to ${target} in the DNS yet.` };
  }

  /** Looks at one domain and writes where it stands. */
  async #look(row: Row): Promise<void> {
    const { host, address } = row;
    const { hostnames } = this.#reach;
    if (hostnames === null) return;
    const now = this.#now;
    const write = (state: DomainState, reason: string | null, more: Partial<Row> = {}) => {
      const next = { ...row, ...more };
      this.#sql.exec(
        `UPDATE domain SET state = ?, reason = ?, hostname = ?, missing = ?, checked = ?, since = ?
         WHERE host = ? AND address = ?`,
        state,
        reason,
        next.hostname,
        next.missing,
        now,
        state === row.state ? row.since : now,
        host,
        address,
      );
    };
    const was = row.state === "live" || row.state === "broken";
    try {
      const proof = await this.#proved(host, address);
      if (!proof.proved) {
        // A name that never was ours holds nothing here: whoever proves it has it.
        write(was ? "broken" : "waiting", proof.reason, { missing: row.missing ?? now });
        return;
      }
      const holder = this.#holder(host);
      if (holder !== null && holder.address !== address) {
        if ((await this.#proved(host, holder.address)).proved) {
          write("waiting", `${host} is in service in another Organization: remove it there first.`);
          return;
        }
        // Its line left the other for this one, and the certificate comes along.
        this.#sql.exec(
          `UPDATE domain SET state = 'waiting', hostname = NULL, since = ?, missing = ?, reason = ?
           WHERE host = ? AND address = ?`,
          now,
          now,
          `The DNS line of ${host} left for another Organization.`,
          host,
          holder.address,
        );
        await this.#serve(holder.address);
      }
      const status = await hostnames.ensure(host);
      if (this.#row(address, host) === null) {
        // Removed meanwhile.
        this.#leave(status.id);
        return;
      }
      const found = { hostname: status.id, missing: null };
      const renewing = row.state === "live" && status.certificate === "pending";
      if (status.routed && (status.certificate === "active" || renewing))
        write("live", null, found);
      else write(was ? "broken" : "checking", certificateReason(host, status), found);
    } catch (error) {
      // Nothing is known: it stays as it was, and is looked at again.
      console.error(JSON.stringify({ domain: "not checked", error: String(error) }));
      this.#sql.exec(
        "UPDATE domain SET checked = ? WHERE host = ? AND address = ?",
        now,
        host,
        address,
      );
    }
  }

  /** Looks at the domains whose time came, and forgets those without their line for too long. */
  async watch(): Promise<void> {
    if (this.#reach.hostnames === null) return;
    const now = this.#now;
    const due = this.#rows("1 ORDER BY checked").filter((r) => this.#due(r) <= now);
    const seen = new Set<string>();
    for (const row of due.slice(0, AT_ONCE)) {
      await this.#look(row);
      const after = this.#row(row.address, row.host);
      if (after?.missing != null && after.missing + FORGOTTEN_AFTER <= now) this.#drop(after);
      seen.add(row.address);
    }
    for (const address of seen)
      await this.#serve(address).catch((error: unknown) =>
        console.error(JSON.stringify({ domains: "not served", address, error: String(error) })),
      );
    await this.#sweep();
  }

  #due(row: Row): number {
    return (row.checked ?? row.since) + pause(row);
  }

  /** When `watch` has something to do next; `null` when nothing is awaited. */
  next(): number | null {
    if (this.#reach.hostnames === null) return null;
    const times = this.#rows("1").map((r) => this.#due(r));
    if (this.#sql.exec("SELECT 1 FROM domain_leaving LIMIT 1").toArray().length > 0)
      times.push(this.#now + 60 * MINUTE);
    return times.length === 0 ? null : Math.min(...times);
  }
}

/** Where the control plane says a name is answered. */
export interface DomainFinder {
  domainAt(host: string): Promise<Place | null>;
}

/** How long a name is taken as found, or as nobody's, without asking the control plane again. */
const FOUND_FOR_MS = MINUTE;
const found = new Map<string, { place: Place | null; until: number }>();

/** The instance that answers at a name outside the platform's domains; `null` for nobody's. */
export async function placeOfDomain(control: DomainFinder, host: string): Promise<Place | null> {
  const now = Date.now();
  const known = found.get(host);
  if (known !== undefined && known.until > now) return known.place;
  const place = await control.domainAt(host);
  if (found.size > 1000) found.clear();
  found.set(host, { place, until: now + FOUND_FOR_MS });
  return place;
}
