/**
 * The mails an app sent, until the provider takes them (`email.send` answers `queued` first).
 * The App Host keeps them in its own SQLite and its alarm sends them: a mail survives a restart,
 * a provider that is down is tried again for a day, and what was sent keeps no content here.
 * A mail may leave twice if the host stops between the provider's answer and its own note.
 */
import {
  MAIL_BLOCKED,
  MAIL_NOBODY,
  fromBase64,
  fromUtf8,
  toBase64,
  utf8,
  type Mailbox,
  type MailNews,
  type OutgoingMail,
} from "@stackforge/host-core";

import { mailAddress } from "./mail-address.ts";
import { line } from "./mail-message.ts";
import { SmtpError, type Refused } from "./smtp.ts";

/** Sends an app's mail; the platform says how, a host without one keeps the mails. */
export interface AppMailer {
  /** The address the app sends from, which no app can pass for the platform's. */
  sender(fromName: string | undefined): Mailbox;
  /** An address of the app where it receives mail; absent when the platform receives none. */
  mailbox?(box: string): string;
  /** Hands a mail over; throws when nobody gets it for a reason that is not theirs. */
  send(mail: OutgoingMail): Promise<HandedOver>;
}

interface HandedOver {
  /** The name the provider gives the mail, which its news come under. */
  provider: string | null;
  /** The recipients it refused at once. */
  refused: Refused[];
}

/** How long after each failed try the next one comes, in minutes: about a day in all. */
const RETRY_MINUTES = [1, 5, 15, 60, 180, 360, 720];
/** While a mail is being sent, nobody else takes it; a host that stopped there tries again after. */
const LEASE_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
/** How long the trace of a mail (its state, never its content) is kept. */
const KEEP_MS = 30 * DAY_MS;
/** Mails sent in one wake: the alarm rings again at once for the rest. */
const BATCH = 10;
/** A row of a Durable Object holds 2 MB. */
const PART_BYTES = 1_000_000;

const TABLES = [
  `CREATE TABLE IF NOT EXISTS sf_mail_queue (id TEXT PRIMARY KEY, created INTEGER NOT NULL,
    due INTEGER, attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL,
    recipients INTEGER NOT NULL, reason TEXT)`,
  `CREATE TABLE IF NOT EXISTS sf_mail_part (id TEXT NOT NULL, n INTEGER NOT NULL,
    data BLOB NOT NULL, PRIMARY KEY (id, n))`,
  // What became of the mails, until the app's trace and its triggers know it.
  `CREATE TABLE IF NOT EXISTS sf_mail_news (seq INTEGER PRIMARY KEY AUTOINCREMENT,
    due INTEGER NOT NULL, mail TEXT NOT NULL, status TEXT NOT NULL, email TEXT, reason TEXT)`,
  // The provider's name of each mail that left.
  `CREATE TABLE IF NOT EXISTS sf_mail_sent (provider TEXT PRIMARY KEY, id TEXT NOT NULL,
    at INTEGER NOT NULL)`,
];

/**
 * The tables of this queue and the trace of the mails: a backup leaves them out, or a restore
 * would send its mails again and forget what left since.
 */
export const isMailTable = (table: string): boolean => table.startsWith("sf_mail");

/** What the provider's errors that never pass say of themselves (Email Service's codes). */
const PERMANENT =
  /^E_(VALIDATION|FIELD|SENDER|RECIPIENT|TOO_MANY_RECIPIENTS|CONTENT|HEADER|ATTACHMENT)/;

/** Whether the same mail can pass later, why, and the provider's code for the logs. */
function failureOf(error: unknown): { retry: boolean; reason: string; code: string } {
  if (error instanceof SmtpError)
    return {
      retry: error.retry,
      reason: error.message,
      code: `SMTP_${error.step}_${error.status}`,
    };
  const { retry, reason } = codeOf(error);
  return { retry, reason, code: reason };
}

function codeOf(error: unknown): { retry: boolean; reason: string } {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") return { retry: !PERMANENT.test(code), reason: code };
  // A message the binding refuses to read is a TypeError without code.
  return error instanceof TypeError
    ? { retry: false, reason: "TypeError" }
    : { retry: true, reason: "unknown" };
}

const addressesOf = (mail: OutgoingMail) => [
  ...new Set([...mail.to, ...mail.cc, ...mail.bcc].map((box) => box.email.toLowerCase())),
];

type Sql = DurableObjectState["storage"]["sql"];

export class MailQueue {
  readonly #sql: Sql;
  /** The news are told one at a time: a late one never overtakes the next. */
  #telling: Promise<void> = Promise.resolve();

  constructor(sql: Sql) {
    this.#sql = sql;
    for (const table of TABLES) sql.exec(table);
  }

  #rows(query: string, ...bindings: unknown[]): unknown[][] {
    return Array.from(this.#sql.exec(query, ...bindings).raw());
  }

  /** Keeps a mail to send now: the host already counted its recipients (`mail_recipients`). */
  add(mail: OutgoingMail): void {
    const now = Date.now();
    const recipients = mail.to.length + mail.cc.length + mail.bcc.length;
    const bytes = utf8(
      JSON.stringify({
        ...mail,
        attachments: mail.attachments.map((f) => ({ ...f, content: toBase64(f.content) })),
      }),
    );
    for (let n = 0; n * PART_BYTES < bytes.length; n += 1)
      this.#sql.exec(
        "INSERT INTO sf_mail_part (id, n, data) VALUES (?, ?, ?)",
        mail.message_id,
        n,
        bytes.slice(n * PART_BYTES, (n + 1) * PART_BYTES),
      );
    this.#sql.exec(
      `INSERT INTO sf_mail_queue (id, created, due, state, recipients) VALUES (?, ?, ?, 'queued', ?)`,
      mail.message_id,
      now,
      now,
      recipients,
    );
  }

  /** When the next mail or the next news is due, in milliseconds; null when nothing waits. */
  nextDue(): number | null {
    const due = this.#rows(
      `SELECT min(due) FROM (SELECT due FROM sf_mail_queue WHERE state = 'queued'
        UNION ALL SELECT due FROM sf_mail_news)`,
    )[0]?.[0];
    return typeof due === "number" ? due : null;
  }

  /** Keeps the waiting mails from leaving, until {@link settleHeld}. */
  hold(): void {
    this.#sql.exec("UPDATE sf_mail_queue SET state = 'held', due = NULL WHERE state = 'queued'");
  }

  /** How many mails are held. */
  held(): number {
    return Number(
      this.#rows("SELECT count(*) FROM sf_mail_queue WHERE state = 'held'")[0]?.[0] ?? 0,
    );
  }

  /** The held mails leave now, or are forgotten: their ids. */
  settleHeld(how: "send" | "drop"): string[] {
    const ids = this.#rows("SELECT id FROM sf_mail_queue WHERE state = 'held'").map(([id]) =>
      String(id),
    );
    if (how === "drop") for (const id of ids) this.#settle(id, "failed", "dropped");
    else
      this.#sql.exec(
        "UPDATE sf_mail_queue SET state = 'queued', due = ? WHERE state = 'held'",
        Date.now(),
      );
    return ids;
  }

  /** The mail the provider goes on naming `provider`; null for one that did not leave from here. */
  sentAs(provider: string): string | null {
    const id = this.#rows("SELECT id FROM sf_mail_sent WHERE provider = ?", provider)[0]?.[0];
    return id === undefined ? null : String(id);
  }

  /** Keeps what became of a mail until `tellDue` hands it over. */
  keepNews(id: string, { status, email, reason }: MailNews): void {
    this.#sql.exec(
      "INSERT INTO sf_mail_news (due, mail, status, email, reason) VALUES (?, ?, ?, ?, ?)",
      Date.now(),
      id,
      status,
      email ?? null,
      reason ?? null,
    );
  }

  /** Hands over the news kept, in their order; all of them again in a minute when one fails. */
  tellDue(tell: (id: string, news: MailNews) => Promise<void>): Promise<void> {
    this.#telling = this.#telling.then(() => this.#tellDue(tell));
    return this.#telling;
  }

  async #tellDue(tell: (id: string, news: MailNews) => Promise<void>): Promise<void> {
    for (;;) {
      const [row] = this.#rows(
        "SELECT seq, mail, status, email, reason FROM sf_mail_news WHERE due <= ? ORDER BY seq LIMIT 1",
        Date.now(),
      );
      if (row === undefined) return;
      const [seq, mail, status, email, reason] = row;
      try {
        await tell(String(mail), {
          status: status as MailNews["status"],
          email: email === null ? undefined : String(email),
          reason: reason === null ? null : String(reason),
        });
      } catch (error) {
        this.#sql.exec("UPDATE sf_mail_news SET due = ?", Date.now() + 60_000);
        console.error(
          JSON.stringify({ source: "platform", event: "app.mail_news_late", error: String(error) }),
        );
        return;
      }
      this.#sql.exec("DELETE FROM sf_mail_news WHERE seq = ?", seq);
    }
  }

  #read(id: string): OutgoingMail {
    const parts = this.#rows("SELECT data FROM sf_mail_part WHERE id = ? ORDER BY n", id).map(
      ([data]) => new Uint8Array(data as ArrayBuffer),
    );
    const bytes = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    const mail = JSON.parse(fromUtf8(bytes)) as Omit<OutgoingMail, "attachments"> & {
      attachments: (Omit<OutgoingMail["attachments"][number], "content"> & { content: string })[];
    };
    return {
      ...mail,
      attachments: mail.attachments.map((f) => ({ ...f, content: fromBase64(f.content) })),
    };
  }

  #settle(id: string, state: "sent" | "failed", reason: string | null): void {
    this.#sql.exec("DELETE FROM sf_mail_part WHERE id = ?", id);
    this.#sql.exec(
      "UPDATE sf_mail_queue SET state = ?, due = NULL, reason = ? WHERE id = ?",
      state,
      reason,
      id,
    );
  }

  /**
   * Sends the mails that are due, but never to the addresses `blocked` gives back, and keeps
   * what became of each one. `gaveUp` hears of the mails that will never leave, with a code that
   * holds no address.
   */
  async sendDue(
    mailer: AppMailer,
    blocked: (emails: string[]) => Promise<string[]>,
    gaveUp: (mail: { id: string; attempts: number; code: string }) => void,
  ): Promise<number> {
    const now = Date.now();
    this.#sql.exec(
      "DELETE FROM sf_mail_queue WHERE state NOT IN ('queued', 'held') AND created < ?",
      now - KEEP_MS,
    );
    this.#sql.exec("DELETE FROM sf_mail_sent WHERE at < ?", now - KEEP_MS);
    const due = this.#rows(
      "SELECT id, attempts FROM sf_mail_queue WHERE state = 'queued' AND due <= ? ORDER BY due LIMIT ?",
      now,
      BATCH,
    );
    for (const row of due) {
      const id = String(row[0]);
      const attempts = Number(row[1]) + 1;
      this.#sql.exec(
        "UPDATE sf_mail_queue SET due = ?, attempts = ? WHERE id = ?",
        Date.now() + LEASE_MS,
        attempts,
        id,
      );
      const mail = this.#read(id);
      const all = addressesOf(mail);
      try {
        const stopped = new Set(await blocked(all));
        const allowed = (boxes: Mailbox[]) =>
          boxes.filter((box) => !stopped.has(box.email.toLowerCase()));
        const to = allowed(mail.to);
        const { provider, refused }: HandedOver =
          to.length === 0
            ? { provider: null, refused: [] }
            : await mailer.send({ ...mail, to, cc: allowed(mail.cc), bcc: allowed(mail.bcc) });
        if (provider !== null)
          this.#sql.exec(
            "INSERT OR REPLACE INTO sf_mail_sent (provider, id, at) VALUES (?, ?, ?)",
            provider,
            id,
            Date.now(),
          );
        // Told first: the news that follow, for the whole mail, leave these addresses as they are.
        for (const email of stopped)
          this.keepNews(id, { status: "blocked", email, reason: MAIL_BLOCKED });
        for (const { email, reason, missing } of refused)
          this.keepNews(id, {
            status: missing ? "bounced" : "failed",
            email: email.toLowerCase(),
            reason,
          });
        const without = new Set([...stopped, ...refused.map((r) => r.email.toLowerCase())]);
        if (to.length > 0 && without.size < all.length) {
          this.#settle(id, "sent", null);
          this.keepNews(id, { status: "sent" });
        } else {
          this.#settle(id, "failed", refused.length > 0 ? "refused" : "blocked");
          if (without.size < all.length)
            this.keepNews(id, { status: "failed", reason: MAIL_NOBODY });
        }
      } catch (error) {
        const { retry, reason, code } = failureOf(error);
        const minutes = RETRY_MINUTES[attempts - 1];
        if (retry && minutes !== undefined) {
          this.#sql.exec(
            "UPDATE sf_mail_queue SET due = ?, reason = ? WHERE id = ?",
            Date.now() + minutes * 60_000,
            reason,
            id,
          );
          this.keepNews(id, { status: "delayed", reason });
        } else {
          this.#settle(id, "failed", reason);
          // The provider has a list of its own; of several recipients, it does not say which one.
          const suppressed = reason === "E_RECIPIENT_SUPPRESSED" && all.length === 1;
          this.keepNews(id, { status: suppressed ? "blocked" : "failed", reason });
          gaveUp({ id, attempts, code });
        }
      }
    }
    return due.length;
  }
}

/**
 * An app's mail through Cloudflare's Email Service. The address is `<app>-<org>@<domain>`, the
 * app by its name in addresses, and the name shown ends with the Organization's: a mail of an app
 * never looks like Forgeron's own.
 */
export function emailServiceMailer(
  email: SendEmail,
  domain: string,
  org: string,
  app: string,
): AppMailer {
  const label = `${app}-${org}`;
  const own = mailAddress(null, label, domain);
  const address = ({ email: to, name }: Mailbox) =>
    name === undefined ? to : { email: to, name: line(name) };
  return {
    mailbox: (box) => mailAddress(box, label, domain),
    sender: (fromName) => ({
      email: own,
      name: `${line(fromName ?? app)} (${org})`,
    }),
    send: async (mail) => {
      const { messageId } = await email.send({
        from: {
          // One queued while the app wrote from its Organization's own domain leaves from ours.
          email: mail.from.email.endsWith(`@${domain}`) ? mail.from.email : own,
          name: mail.from.name ?? app,
        },
        to: mail.to.map(address),
        ...(mail.cc.length === 0 ? {} : { cc: mail.cc.map(address) }),
        ...(mail.bcc.length === 0 ? {} : { bcc: mail.bcc.map(address) }),
        ...(mail.reply_to === null ? {} : { replyTo: address(mail.reply_to) }),
        subject: line(mail.subject),
        // Absent in a mail queued by an older version.
        ...(Object.keys(mail.headers ?? {}).length === 0 ? {} : { headers: mail.headers }),
        ...(mail.text === null ? {} : { text: mail.text }),
        ...(mail.html === null ? {} : { html: mail.html }),
        ...(mail.attachments.length === 0
          ? {}
          : {
              attachments: mail.attachments.map((f) => ({
                filename: line(f.filename),
                type: f.content_type,
                content: new Uint8Array(f.content),
                ...(f.inline_id === null
                  ? { disposition: "attachment" as const }
                  : { disposition: "inline" as const, contentId: f.inline_id }),
              })),
            }),
      });
      return { provider: messageId, refused: [] };
    },
  };
}
