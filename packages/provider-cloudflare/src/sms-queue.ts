/**
 * The text messages an app sends, until the provider takes them, then until it says what became
 * of them. The App Host keeps them in its own SQLite and its alarm sends them, as it does for the
 * mails. The number and the text are erased as soon as the provider took the message. A message
 * may leave twice if the host stops between the provider's answer and its own note.
 */
import { hostError } from "@stackforge/contracts/host-api";
import {
  Failure,
  maskedNumber,
  smsAnswer,
  smsOutcome,
  smsRequest,
  smsStateRequest,
  type OutgoingSms,
  type SmsAccount,
  type SmsRequest,
  type SmsState,
} from "@stackforge/host-core";

/** How long after each failed try the next one comes, in minutes: past two hours it is old news. */
const RETRY_MINUTES = [1, 5, 15, 30, 60];
/** When the provider is asked what became of a message, in minutes after the last time. */
const ASK_MINUTES = [1, 5, 30, 120, 300];
/** While a message is being sent, nobody else takes it. */
const LEASE_MS = 60_000;
/** How long the trace of a message (its state, never its text) is kept: a month and more, to count it. */
const KEEP_MS = 35 * 86_400_000;
/** Messages sent or asked for in one wake: the alarm rings again at once for the rest. */
const BATCH = 20;
/** Past it the app is told to slow down. */
const WAITING = 1000;
const ANSWER_MS = 15_000;

const TABLE = `CREATE TABLE IF NOT EXISTS sf_sms_queue (id TEXT PRIMARY KEY,
  number TEXT NOT NULL, tag TEXT, created INTEGER NOT NULL, due INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL, message TEXT,
  parts INTEGER NOT NULL, ref TEXT, reason TEXT)`;

/** A backup leaves it out: a restore would send its messages again. */
export const isSmsTable = (table: string): boolean => table.startsWith("sf_sms_");

/** What the Organization lets an app send with. */
export interface SmsRoute {
  account: SmsAccount;
  /** The countries it may write to (`+33`). */
  prefixes: string[];
  /** The messages it may send in a month, as the provider bills them. */
  limit: number;
}

/** A text message an app sent, without its text; most of its number is hidden. */
export interface SmsLogLine extends SmsState {
  number: string;
  parts: number;
  attempts: number;
}

/** Asks the provider; null when it does not answer. The tests answer in its place. */
export type SmsAsk = (request: SmsRequest) => Promise<{ status: number; body: string } | null>;

export const askProvider: SmsAsk = async ({ method, url, headers, body }) => {
  try {
    const answer = await fetch(url, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    return { status: answer.status, body: await answer.text() };
  } catch {
    // The error could name the account.
    return null;
  }
};

/** Sends one message now. */
export async function sendSms(
  ask: SmsAsk,
  account: SmsAccount,
  message: { to: string; text: string },
): Promise<ReturnType<typeof smsAnswer>> {
  const answer = await ask(await smsRequest(account, message, Math.floor(Date.now() / 1000)));
  return answer === null
    ? { taken: false, retry: true, reason: "unreachable" }
    : smsAnswer(account, answer.status, answer.body);
}

type Sql = DurableObjectState["storage"]["sql"];

export class SmsQueue {
  readonly #sql: Sql;
  /** One wake at a time: two would send past the month's limit. */
  #sending: Promise<void> = Promise.resolve();

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(TABLE);
  }

  #rows(query: string, ...bindings: unknown[]): unknown[][] {
    return Array.from(this.#sql.exec(query, ...bindings).raw());
  }

  /** Keeps a message to send now; the same id is kept once. */
  add({ id, to, text, tag, parts }: OutgoingSms): void {
    const waiting = this.#rows("SELECT count(*) FROM sf_sms_queue WHERE state = 'queued'")[0]?.[0];
    if (Number(waiting) >= WAITING)
      throw new Failure(
        hostError("rate_limited", `${WAITING} text messages already wait to be sent.`, {
          retry_after: 60,
        }),
      );
    const now = Date.now();
    this.#sql.exec(
      `INSERT OR IGNORE INTO sf_sms_queue (id, number, tag, created, due, state, message, parts)
       VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
      id,
      maskedNumber(to),
      tag,
      now,
      now,
      JSON.stringify({ to, text }),
      parts,
    );
  }

  /** Drops the messages that wait: those of a version Forgeron stopped never leave. */
  drop(): void {
    this.#sql.exec(
      `UPDATE sf_sms_queue SET state = 'failed', due = NULL, message = NULL,
         reason = 'its version was stopped' WHERE state = 'queued'`,
    );
  }

  /** When the next message is to be sent or asked for, in milliseconds; null when none is. */
  nextDue(): number | null {
    const due = this.#rows("SELECT min(due) FROM sf_sms_queue")[0]?.[0];
    return typeof due === "number" ? due : null;
  }

  /** The latest messages first, or the one of this id. */
  log(limit: number, id: string | null = null): SmsLogLine[] {
    return this.#rows(
      `SELECT id, number, tag, created, state, parts, attempts, reason FROM sf_sms_queue
       WHERE ?1 IS NULL OR id = ?1 ORDER BY created DESC, rowid DESC LIMIT ?2`,
      id,
      limit,
    ).map(([name, number, tag, created, state, parts, attempts, reason]) => ({
      id: String(name),
      number: String(number),
      tag: tag === null ? null : String(tag),
      at: new Date(Number(created)).toISOString(),
      status: state as SmsState["status"],
      parts: Number(parts),
      attempts: Number(attempts),
      reason: reason === null ? null : String(reason),
    }));
  }

  /** What the app sent since the first of the month (UTC), as the provider bills it. */
  usedThisMonth(): number {
    const now = new Date();
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth());
    const used = this.#rows(
      "SELECT coalesce(sum(parts), 0) FROM sf_sms_queue WHERE ref IS NOT NULL AND created >= ?",
      start,
    );
    return Number(used[0]?.[0]);
  }

  #settle(id: string, state: SmsState["status"], reason: string | null): void {
    this.#sql.exec(
      "UPDATE sf_sms_queue SET state = ?, due = NULL, message = NULL, reason = ? WHERE id = ?",
      state,
      reason,
      id,
    );
  }

  /** Sends what is due, and asks what became of the rest. */
  sendDue(ask: SmsAsk, route: () => Promise<SmsRoute | null>): Promise<void> {
    const sent = this.#sending.then(() => this.#sendDue(ask, route));
    this.#sending = sent.catch(() => undefined);
    return sent;
  }

  async #sendDue(ask: SmsAsk, route: () => Promise<SmsRoute | null>): Promise<void> {
    this.#sql.exec("DELETE FROM sf_sms_queue WHERE created < ?", Date.now() - KEEP_MS);
    for (let done = 0; done < BATCH; done += 1) {
      const [row] = this.#rows(
        `SELECT id, state, attempts, message, parts, ref FROM sf_sms_queue WHERE due <= ?
         ORDER BY due, rowid LIMIT 1`,
        Date.now(),
      );
      if (row === undefined) return;
      const [id, attempts] = [String(row[0]), Number(row[2])];
      this.#sql.exec("UPDATE sf_sms_queue SET due = ? WHERE id = ?", Date.now() + LEASE_MS, id);
      const way = await route();
      if (row[1] === "queued") {
        const message = JSON.parse(String(row[3])) as { to: string; text: string };
        await this.#send(ask, way, id, attempts, message, Number(row[4]));
      } else await this.#follow(ask, way?.account ?? null, id, attempts, String(row[5]));
    }
  }

  async #send(
    ask: SmsAsk,
    route: SmsRoute | null,
    id: string,
    attempts: number,
    message: { to: string; text: string },
    parts: number,
  ): Promise<void> {
    if (route === null) return this.#settle(id, "failed", "not_connected");
    if (!route.prefixes.some((prefix) => message.to.startsWith(prefix)))
      return this.#settle(id, "failed", "country_closed");
    if (this.usedThisMonth() + parts > route.limit) return this.#settle(id, "failed", "over_limit");
    const answer = await sendSms(ask, route.account, message);
    if (answer.taken) {
      this.#sql.exec(
        `UPDATE sf_sms_queue SET state = 'sent', message = NULL, reason = NULL, ref = ?, due = ?,
         attempts = 0 WHERE id = ?`,
        answer.ref,
        Date.now() + ASK_MINUTES[0]! * 60_000,
        id,
      );
      return;
    }
    const minutes = RETRY_MINUTES[attempts];
    if (!answer.retry || minutes === undefined) return this.#settle(id, "failed", answer.reason);
    this.#sql.exec(
      "UPDATE sf_sms_queue SET due = ?, attempts = ?, reason = ? WHERE id = ?",
      Date.now() + minutes * 60_000,
      attempts + 1,
      answer.reason,
      id,
    );
  }

  /** Asks what became of a message the provider took; after a few times, it stays `sent`. */
  async #follow(
    ask: SmsAsk,
    account: SmsAccount | null,
    id: string,
    attempts: number,
    ref: string,
  ): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const answer = account === null ? null : await ask(await smsStateRequest(account, ref, now));
    const end =
      account === null || answer === null ? null : smsOutcome(account, answer.status, answer.body);
    if (end !== null) return this.#settle(id, end.status, end.reason);
    const minutes = ASK_MINUTES[attempts + 1];
    this.#sql.exec(
      "UPDATE sf_sms_queue SET due = ?, attempts = ? WHERE id = ?",
      minutes === undefined ? null : Date.now() + minutes * 60_000,
      attempts + 1,
      id,
    );
  }
}
