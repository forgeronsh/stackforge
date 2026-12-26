/**
 * The browsers people added to be told outside the apps (Web Push), and what waits to be shown on
 * them. The Org Host keeps both in its own SQLite and its alarm sends: a browser is added once,
 * at the address of the Organization, for every app. The server that hosts itself does the same
 * (`push.rs` of `sf-serve`), with the same tables.
 *
 * A normal push waits a minute, and goes only when its person has not seen the notification in
 * the app by then; an urgent one goes at once. Neither the text nor the address of a browser is
 * ever logged.
 */
import {
  PUSH_SIGNED_SECONDS,
  PUSH_TTL,
  pushAnswer,
  pushRequest,
  pushSignature,
  pushText,
  pushTopic,
  type OutgoingPush,
  type PushAnswer,
  type PushKey,
  type PushRequest,
  type PushTarget,
} from "@stackforge/host-core";

/** How long a person has to see the notification in the app before their devices show it. */
const PUSH_WAIT_MS = 60_000;
/** How long after each failed try the next one comes, in minutes: past it, it is old news. */
const RETRY_MINUTES = [1, 5, 15, 60, 180];
/** While a push is being sent, nobody else takes it. */
const LEASE_MS = 60_000;
/** Pushes sent in one wake, and how many together: the alarm rings again at once for the rest. */
const BATCH = 120;
const TOGETHER = 6;
/** The browsers one person may add: past it, the one seen the longest ago goes. */
const DEVICES = 20;
const ANSWER_MS = 15_000;

/** `endpoint` is where its push service takes the messages; `kind` leaves room for the phones' apps. */
export const PUSH_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS device (id TEXT PRIMARY KEY,
    person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, session TEXT NOT NULL,
    kind TEXT NOT NULL, label TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT, auth TEXT,
    hidden INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, seen INTEGER NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS device_person ON device (person)",
  `CREATE TABLE IF NOT EXISTS push_queue (seq INTEGER PRIMARY KEY AUTOINCREMENT,
    device TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE,
    notification INTEGER NOT NULL,
    push TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)`,
  "CREATE INDEX IF NOT EXISTS push_queue_due ON push_queue (due)",
  `CREATE TABLE IF NOT EXISTS push_signature (audience TEXT PRIMARY KEY, value TEXT NOT NULL,
    until INTEGER NOT NULL)`,
];

/** A browser a person added, as they read it. */
export interface Device {
  id: string;
  label: string;
  /** It shows only which app has something new, not what. */
  hidden: boolean;
  created: number;
}

/** Hands one push to its service; null when it does not answer. The tests answer in its place. */
export type PushPost = (request: PushRequest) => Promise<PushAnswer | null>;

export const postPush: PushPost = async ({ url, headers, body }) => {
  try {
    const answer = await fetch(url, {
      method: "POST",
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    await answer.body?.cancel();
    return pushAnswer(answer.status, answer.headers.get("retry-after"));
  } catch {
    // The error could name the device.
    return null;
  }
};

/** What sending needs of the Organization. */
export interface PushSender {
  post: PushPost;
  key: PushKey;
  /** The Organization's own address, `https://…`. */
  origin: string;
  /** The name of an app the person may open now; null when they may not. */
  appName(person: string, app: string): string | null;
  /** Whether they, or an admin, turned these pushes off. */
  off(person: string, app: string, message: string | null): boolean;
}

interface Waiting {
  seq: number;
  attempts: number;
  push: OutgoingPush;
  device: PushTarget & { id: string; hidden: boolean };
  person: string;
  notification: number;
  app: string;
  message: string | null;
}

type Sql = DurableObjectState["storage"]["sql"];

export class PushQueue {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
  }

  #rows(query: string, ...bindings: unknown[]): unknown[][] {
    return Array.from(this.#sql.exec(query, ...bindings).raw());
  }

  /** Adds a browser, for the session it was added with; one that was there changes hands. */
  add(person: string, session: string, label: string, target: PushTarget): string {
    const now = Math.floor(Date.now() / 1000);
    const known = this.#rows(
      "SELECT id, person FROM device WHERE endpoint = ?",
      target.endpoint,
    )[0];
    // Somebody else's: what waited for them never shows here.
    if (known !== undefined && known[1] !== person) this.remove(String(known[1]), String(known[0]));
    const id = this.#rows(
      `INSERT INTO device (id, person, session, kind, label, endpoint, p256dh, auth, created, seen)
       VALUES (?1, ?2, ?3, 'web', ?4, ?5, ?6, ?7, ?8, ?8)
       ON CONFLICT (endpoint) DO UPDATE SET session = ?3, label = ?4, p256dh = ?6, auth = ?7,
         seen = ?8 RETURNING id`,
      `dev_${crypto.randomUUID().replaceAll("-", "")}`,
      person,
      session,
      label,
      target.endpoint,
      target.p256dh,
      target.auth,
      now,
    )[0]?.[0];
    this.#rows(
      `DELETE FROM device WHERE person = ?1 AND id NOT IN (SELECT id FROM device WHERE person = ?1
       ORDER BY seen DESC, rowid DESC LIMIT ${DEVICES})`,
      person,
    );
    return String(id);
  }

  /** The browsers of a person, the last one added first. */
  list(person: string): Device[] {
    return this.#rows(
      "SELECT id, label, hidden, created FROM device WHERE person = ? ORDER BY created DESC, rowid DESC",
      person,
    ).map(([id, label, hidden, created]) => ({
      id: String(id),
      label: String(label),
      hidden: Number(hidden) === 1,
      created: Number(created),
    }));
  }

  /** False when it is not theirs. */
  remove(person: string, id: string): boolean {
    return (
      this.#rows("DELETE FROM device WHERE id = ? AND person = ? RETURNING 1", id, person).length >
      0
    );
  }

  /** Hides what the pushes say on this browser, or shows it; false when it is not theirs. */
  hide(person: string, id: string, hidden: boolean): boolean {
    const set = "UPDATE device SET hidden = ? WHERE id = ? AND person = ? RETURNING 1";
    return this.#rows(set, hidden ? 1 : 0, id, person).length > 0;
  }

  /**
   * Somebody signed in on this browser: it follows their session when it is the same person, else
   * it is taken away from the other one.
   */
  signedIn(id: string, person: string, session: string): void {
    this.#rows("DELETE FROM device WHERE id = ? AND person <> ?", id, person);
    this.#rows("UPDATE device SET session = ? WHERE id = ?", session, id);
  }

  /** Signed out: nothing shows any more on the browsers of this session. */
  signedOut(session: string): void {
    this.#rows("DELETE FROM device WHERE session = ?", session);
  }

  /** Keeps a push for each browser of the person. */
  queue(person: string, notification: number, push: OutgoingPush): void {
    this.#rows(
      `INSERT INTO push_queue (device, notification, push, due)
       SELECT id, ?, ?, ? FROM device WHERE person = ?`,
      notification,
      JSON.stringify(push),
      Date.now() + (push.urgent ? 0 : PUSH_WAIT_MS),
      person,
    );
  }

  /** When the next push is to be sent, in milliseconds; null when none is. */
  nextDue(): number | null {
    const due = this.#rows("SELECT min(due) FROM push_queue")[0]?.[0];
    return typeof due === "number" ? due : null;
  }

  /** What is due and could not be handled waits a minute, and is dropped after a day. */
  postpone(): void {
    const now = Date.now();
    this.#rows(
      "DELETE FROM push_queue WHERE notification IN (SELECT id FROM notification WHERE created < ?)",
      Math.floor(now / 1000) - PUSH_TTL,
    );
    this.#rows("UPDATE push_queue SET due = ? WHERE due <= ?", now + PUSH_WAIT_MS, now);
  }

  /** Sends what is due. Called by the alarm alone, one wake at a time. */
  async sendDue(sender: PushSender): Promise<void> {
    // What was seen in the app meanwhile, or is gone, is not told again.
    this.#rows(
      `DELETE FROM push_queue WHERE notification NOT IN
       (SELECT id FROM notification WHERE read IS NULL)`,
    );
    const due = this.#due();
    for (let at = 0; at < due.length; at += TOGETHER)
      await Promise.all(due.slice(at, at + TOGETHER).map((one) => this.#send(sender, one)));
  }

  #due(): Waiting[] {
    const rows = this.#rows(
      `SELECT q.seq, q.attempts, q.push, d.id, d.hidden, d.endpoint, d.p256dh, d.auth, n.person,
         n.id, n.app, n.tag
       FROM push_queue q JOIN device d ON d.id = q.device JOIN notification n ON n.id = q.notification
       WHERE q.due <= ? ORDER BY q.due, q.seq LIMIT ${BATCH}`,
      Date.now(),
    );
    this.#rows(
      "UPDATE push_queue SET due = ? WHERE seq IN (SELECT value FROM json_each(?))",
      Date.now() + LEASE_MS,
      JSON.stringify(rows.map(([seq]) => seq)),
    );
    return rows.map((row) => ({
      seq: Number(row[0]),
      attempts: Number(row[1]),
      push: JSON.parse(String(row[2])) as OutgoingPush,
      device: {
        id: String(row[3]),
        hidden: Number(row[4]) === 1,
        endpoint: String(row[5]),
        p256dh: String(row[6]),
        auth: String(row[7]),
      },
      person: String(row[8]),
      notification: Number(row[9]),
      app: String(row[10]),
      message: row[11] === null ? null : String(row[11]),
    }));
  }

  async #send(sender: PushSender, waiting: Waiting): Promise<void> {
    const { seq, attempts, push, device, person, app, message } = waiting;
    const done = () => void this.#rows("DELETE FROM push_queue WHERE seq = ?", seq);
    // Things may have changed since it was sent: the app closed to them, or their own choice.
    const name = sender.appName(person, app);
    if (name === null || sender.off(person, app, message)) return done();
    const text = pushText({
      title: device.hidden ? name : push.title,
      body: device.hidden ? null : push.body,
      navigate: `${sender.origin}/_sf/push/open/${waiting.notification}`,
      // Two apps may name the same thing.
      tag: push.tag === null ? null : `${app}/${push.tag}`,
    });
    const answer = await sender.post(
      await pushRequest(device, text, {
        signature: await this.#signature(sender, new URL(device.endpoint).origin),
        urgent: push.urgent,
        topic: push.tag === null ? null : await pushTopic(app, push.tag),
      }),
    );
    if (answer?.sent === true) return done();
    if (answer?.gone === true) return void this.#rows("DELETE FROM device WHERE id = ?", device.id);
    const minutes = RETRY_MINUTES[attempts];
    if ((answer !== null && !answer.retry) || minutes === undefined) {
      const reason = answer?.reason ?? "unreachable";
      console.error(JSON.stringify({ push: "not sent", app, device: device.id, reason }));
      return done();
    }
    const wait = Math.max(minutes * 60_000, (answer?.after ?? 0) * 1000);
    this.#rows(
      "UPDATE push_queue SET due = ?, attempts = ? WHERE seq = ?",
      Date.now() + wait,
      attempts + 1,
      seq,
    );
  }

  /** The Organization's signature for one service, the same for half its life: Apple asks for it. */
  async #signature({ key, origin }: PushSender, audience: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const kept = this.#rows(
      "SELECT value FROM push_signature WHERE audience = ? AND until > ?",
      audience,
      now,
    )[0]?.[0];
    // A restore may have brought another key.
    if (typeof kept === "string" && kept.endsWith(`k=${key.public}`)) return kept;
    const value = await pushSignature(key, audience, origin, now);
    this.#rows(
      "INSERT OR REPLACE INTO push_signature (audience, value, until) VALUES (?, ?, ?)",
      audience,
      value,
      now + PUSH_SIGNED_SECONDS / 2,
    );
    return value;
  }
}
