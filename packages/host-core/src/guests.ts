/**
 * The guests of one app: people who are no members of the Organization, exist in this app alone,
 * and sign in with a code sent by mail. Kept in the host's own tables, never in the app's: the
 * app knows a guest by their id.
 */
import { toBase64Url } from "./bytes.ts";
import { sha256 } from "./digest.ts";
import { scalar, type SqlDriver } from "./driver.ts";
import { ulid } from "./access/ids.ts";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sf_guest (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
    created INTEGER NOT NULL, seen INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_guest_code (email TEXT PRIMARY KEY, code TEXT NOT NULL,
    expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)`,
  // The codes asked for in the hour that started at `since`.
  `CREATE TABLE IF NOT EXISTS sf_guest_rate (who TEXT PRIMARY KEY, since INTEGER NOT NULL,
    sent INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_guest_session (token TEXT PRIMARY KEY, guest TEXT NOT NULL
    REFERENCES sf_guest(id) ON DELETE CASCADE, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_guest_link (token TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    page TEXT NOT NULL, params TEXT NOT NULL, expires INTEGER NOT NULL)`,
  // Those who were removed: a backup made before does not bring them back.
  "CREATE TABLE IF NOT EXISTS sf_guest_erased (id TEXT PRIMARY KEY, at INTEGER NOT NULL)",
];

/** The tables a backup leaves out: a restore signs everyone out, and brings back no ended link. */
export const GUEST_SIGN_IN_TABLES: readonly string[] = [
  "sf_guest_code",
  "sf_guest_link",
  "sf_guest_rate",
  "sf_guest_session",
];

/** The code sent by mail, as for the members: 6 digits, 10 minutes, 5 tries, 5 codes an hour. */
export const GUEST_CODE = {
  digits: 6,
  seconds: 600,
  attempts: 5,
  perHour: 5,
  /** The mails one address gets in an hour because it is invited. */
  invitationsPerHour: 5,
  /** The codes one visitor asks for in an hour, whatever the addresses. */
  perVisitor: 20,
} as const;
/** A guest signs in again after 30 days. */
const GUEST_SESSION_SECONDS = 30 * 24 * 3600;

const EMAIL = /^[^\s@<>()",;:]{1,64}@[^\s@<>()",;:]{1,189}$/;

/** The mail that invites a guest. It gives no right: they sign in with a code there. */
export const invitationMail = (app: string, url: string): { subject: string; text: string } => ({
  subject: `You are invited to ${app}`,
  text: `Hello,\n\nYou are invited to ${app}: ${url}\n\nSign in there with this address: we mail you a code, there is no password.\n`,
});

/** An address as it is kept, or null when it is none. */
const addressOf = (email: string): string | null => {
  const address = email.trim().toLowerCase();
  return EMAIL.test(address) ? address : null;
};

function digits(count: number): string {
  let out = "";
  while (out.length < count)
    for (const byte of crypto.getRandomValues(new Uint8Array(count)))
      // 250 and over would make the first digits come more often.
      if (byte < 250 && out.length < count) out += String(byte % 10);
  return out;
}

export interface Guest {
  id: string;
  email: string;
}

/** `created` and `seen` in seconds. */
interface KnownGuest extends Guest {
  created: number;
  seen: number;
}

/** What a link opens: one page, as the app declares it, with these parameters. */
export interface GuestLink {
  id: string;
  page: string;
  params: Record<string, string>;
}

export class Guests {
  readonly #sql: SqlDriver;
  readonly #now: () => number;

  /** `now` gives seconds. */
  constructor(sql: SqlDriver, now: () => number) {
    this.#sql = sql;
    this.#now = now;
    for (const statement of SCHEMA) sql.exec(statement);
  }

  /** The guest who has this address, made when there is none. Null when it is no address. */
  invite(email: string): Guest | null {
    const address = addressOf(email);
    if (address === null) return null;
    return this.#sql.transaction(() => this.#made(address));
  }

  /** The same for an invitation by mail; null when this address got too many of them. */
  inviteByMail(email: string): Guest | null {
    const address = addressOf(email);
    if (address === null) return null;
    const now = this.#now();
    return this.#sql.transaction(() => {
      this.#sql.exec("DELETE FROM sf_guest_rate WHERE since <= ?", [now - 3600]);
      if (!this.#count(`invite:${address}`, GUEST_CODE.invitationsPerHour, now)) return null;
      return this.#made(address);
    });
  }

  #made(address: string): Guest | null {
    const now = this.#now();
    this.#sql.exec(
      "INSERT INTO sf_guest (id, email, created, seen) VALUES (?, ?, ?, ?) ON CONFLICT (email) DO NOTHING",
      [`gst_${ulid(now * 1000, crypto.getRandomValues(new Uint8Array(10)))}`, address, now, now],
    );
    return this.#byEmail(address);
  }

  /**
   * A code to send to this address, or null when none leaves: nobody was invited there (unless
   * `open`: whoever asks may come), it had too many, or this visitor asked for too many. Whoever
   * asked is told the same.
   */
  requestCode(email: string, open: boolean, visitor: string): { to: string; code: string } | null {
    const address = addressOf(email);
    if (address === null) return null;
    const now = this.#now();
    return this.#sql.transaction(() => {
      this.#sql.exec("DELETE FROM sf_guest_rate WHERE since <= ?", [now - 3600]);
      this.#sql.exec("DELETE FROM sf_guest_code WHERE expires <= ?", [now]);
      if (!this.#count(visitor, GUEST_CODE.perVisitor, now)) return null;
      if (!open && this.#byEmail(address) === null) return null;
      if (!this.#count(address, GUEST_CODE.perHour, now)) return null;
      const code = digits(GUEST_CODE.digits);
      this.#sql.exec(
        "INSERT OR REPLACE INTO sf_guest_code (email, code, expires) VALUES (?, ?, ?)",
        [address, sha256(code), now + GUEST_CODE.seconds],
      );
      return { to: address, code };
    });
  }

  /** Opens a session for the code sent by mail: right, in time, within 5 tries, once. */
  signIn(email: string, code: string, open: boolean): { token: string; expires: number } | null {
    const address = addressOf(email);
    if (address === null) return null;
    const now = this.#now();
    return this.#sql.transaction(() => {
      // The try is counted before the code is read.
      this.#sql.exec("UPDATE sf_guest_code SET attempts = attempts + 1 WHERE email = ?", [address]);
      const right = this.#sql.exec(
        "SELECT 1 FROM sf_guest_code WHERE email = ? AND code = ? AND expires > ? AND attempts <= ?",
        [address, sha256(code.trim()), now, GUEST_CODE.attempts],
      );
      if (right.rows.length === 0) return null;
      this.#sql.exec("DELETE FROM sf_guest_code WHERE email = ?", [address]);
      // Removed since the code left, or never invited: only an open app takes them.
      const guest = this.#byEmail(address) ?? (open ? this.#made(address) : null);
      if (guest === null) return null;
      const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
      const expires = now + GUEST_SESSION_SECONDS;
      this.#sql.exec("DELETE FROM sf_guest_session WHERE expires <= ?", [now]);
      this.#sql.exec("INSERT INTO sf_guest_session (token, guest, expires) VALUES (?, ?, ?)", [
        sha256(token),
        guest.id,
        expires,
      ]);
      this.#sql.exec("UPDATE sf_guest SET seen = ? WHERE id = ?", [now, guest.id]);
      return { token, expires };
    });
  }

  /** Whose session `token` is, still open; their visit is noted, by day. */
  whoIs(token: string): Guest | null {
    const now = this.#now();
    const { rows } = this.#sql.exec(
      `SELECT g.id, g.email, g.seen FROM sf_guest_session s JOIN sf_guest g ON g.id = s.guest
       WHERE s.token = ? AND s.expires > ?`,
      [sha256(token), now],
    );
    const [found] = rows;
    if (found === undefined) return null;
    const id = String(found[0]);
    if (now - Number(found[2]) >= 24 * 3600)
      this.#sql.exec("UPDATE sf_guest SET seen = ? WHERE id = ?", [now, id]);
    return { id, email: String(found[1]) };
  }

  signOut(token: string): void {
    this.#sql.exec("DELETE FROM sf_guest_session WHERE token = ?", [sha256(token)]);
  }

  /** The guest leaves: signed out everywhere, and unknown. Their rows are the app's to erase. */
  remove(id: string): boolean {
    return this.#sql.transaction(() => {
      const email = scalar(this.#sql.exec("SELECT email FROM sf_guest WHERE id = ?", [id]));
      if (email === null) return false;
      this.#sql.exec("DELETE FROM sf_guest_session WHERE guest = ?", [id]);
      this.#sql.exec("DELETE FROM sf_guest_code WHERE email = ?", [email]);
      // The counts of the hour hold the address too.
      this.#sql.exec("DELETE FROM sf_guest_rate WHERE who IN (?, 'invite:' || ?)", [email, email]);
      this.#sql.exec("DELETE FROM sf_guest WHERE id = ?", [id]);
      this.#sql.exec("INSERT OR REPLACE INTO sf_guest_erased (id, at) VALUES (?, ?)", [
        id,
        this.#now(),
      ]);
      return true;
    });
  }

  /** A link to one page, and the secret that opens it: only its hash is kept. */
  link(page: string, params: Record<string, string>, seconds: number) {
    const now = this.#now();
    const id = `lnk_${ulid(now * 1000, crypto.getRandomValues(new Uint8Array(10)))}`;
    const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    this.#sql.transaction(() => {
      this.#sql.exec("DELETE FROM sf_guest_link WHERE expires <= ?", [now]);
      this.#sql.exec(
        "INSERT INTO sf_guest_link (token, id, page, params, expires) VALUES (?, ?, ?, ?, ?)",
        [sha256(token), id, page, JSON.stringify(params), now + seconds],
      );
    });
    return { id, token };
  }

  /** What the link of this secret opens, while it holds. */
  opened(token: string): GuestLink | null {
    const { rows } = this.#sql.exec(
      "SELECT id, page, params FROM sf_guest_link WHERE token = ? AND expires > ?",
      [sha256(token), this.#now()],
    );
    const [found] = rows;
    if (found === undefined) return null;
    const params = JSON.parse(String(found[2])) as Record<string, string>;
    return { id: String(found[0]), page: String(found[1]), params };
  }

  unlink(id: string): boolean {
    return this.#sql.transaction(() => {
      const known = scalar(this.#sql.exec("SELECT id FROM sf_guest_link WHERE id = ?", [id]));
      this.#sql.exec("DELETE FROM sf_guest_link WHERE id = ?", [id]);
      return known !== null;
    });
  }

  /** Who was removed so far, by id, and when. */
  erased(): [id: string, at: number][] {
    return this.#sql
      .exec("SELECT id, at FROM sf_guest_erased")
      .rows.map(([id, at]) => [String(id), Number(at)]);
  }

  /** Removes again, in an older copy just put back, the guests removed since. */
  eraseAgain(erased: readonly [id: string, at: number][]): void {
    for (const [id, at] of erased) {
      this.#sql.exec("INSERT OR REPLACE INTO sf_guest_erased (id, at) VALUES (?, ?)", [id, at]);
      this.#sql.exec("DELETE FROM sf_guest WHERE id = ?", [id]);
    }
  }

  get(id: string): KnownGuest | null {
    return this.#known("WHERE id = ?", [id])[0] ?? null;
  }

  /** `limit` guests at most, by id, after `after`; `before`: those last seen before, in seconds. */
  list({
    after = "",
    before = Number.MAX_SAFE_INTEGER,
    limit,
  }: {
    after?: string | undefined;
    before?: number | undefined;
    limit: number;
  }): KnownGuest[] {
    return this.#known("WHERE id > ? AND seen < ? ORDER BY id LIMIT ?", [after, before, limit]);
  }

  #known(which: string, params: (string | number)[]): KnownGuest[] {
    const { rows } = this.#sql.exec(
      `SELECT id, email, created, seen FROM sf_guest ${which}`,
      params,
    );
    return rows.map(([id, email, created, seen]) => ({
      id: String(id),
      email: String(email),
      created: Number(created),
      seen: Number(seen),
    }));
  }

  /** One more code for `who` this hour, an address or a visitor: false past `max`. */
  #count(who: string, max: number, now: number): boolean {
    const sent = scalar(this.#sql.exec("SELECT sent FROM sf_guest_rate WHERE who = ?", [who]));
    if (Number(sent ?? 0) >= max) return false;
    this.#sql.exec(
      `INSERT INTO sf_guest_rate (who, since, sent) VALUES (?, ?, 1)
       ON CONFLICT (who) DO UPDATE SET sent = sent + 1`,
      [who, now],
    );
    return true;
  }

  #byEmail(address: string): Guest | null {
    const id = scalar(this.#sql.exec("SELECT id FROM sf_guest WHERE email = ?", [address]));
    return id === null ? null : { id: String(id), email: address };
  }
}
