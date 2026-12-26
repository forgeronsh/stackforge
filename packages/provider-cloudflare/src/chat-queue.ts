/**
 * The messages an app posts in chat channels, until the tool takes them. The App Host keeps them
 * in its own SQLite and its alarm posts them, as it does for the mails: one a second in each
 * channel (Slack's pace), again later when the tool is down, and the text is erased once settled.
 * A message may be posted twice if the host stops between the tool's answer and its own note.
 */
import { hostError } from "@stackforge/contracts/host-api";
import {
  Failure,
  chatAnswer,
  chatBody,
  chatTool,
  type ChatAnswer,
  type OutgoingChat,
} from "@stackforge/host-core";

/** The name of a channel's address in the Vault: no secret of an app can have it. */
export const chatSecret = (channel: string) => `chat.${channel}`;

/** How long after each failed try the next one comes, in minutes: about a day in all. */
const RETRY_MINUTES = [1, 5, 15, 60, 180, 360, 720];
/** While a message is being posted, nobody else takes it. */
const LEASE_MS = 60_000;
/** Between two messages of a channel. */
const PACE_MS = 1000;
/** How long the trace of a message (its state, never its text) is kept. */
const KEEP_MS = 30 * 86_400_000;
/** Messages posted in one wake: the alarm rings again at once for the rest. */
const BATCH = 10;
/** Past it the app is told to slow down: at one a second, more would wait too long to matter. */
const WAITING = 1000;
/** How long a chat tool has to answer. */
const ANSWER_MS = 10_000;

const TABLES = [
  `CREATE TABLE IF NOT EXISTS sf_chat_queue (id TEXT PRIMARY KEY,
    channel TEXT NOT NULL, tag TEXT, created INTEGER NOT NULL, due INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL, message TEXT, reason TEXT)`,
  // Until when nothing is posted in a channel: its pace, or what the tool asked for.
  `CREATE TABLE IF NOT EXISTS sf_chat_hold (channel TEXT PRIMARY KEY, until INTEGER NOT NULL)`,
];
/** The messages that wait, each with when its turn comes at the earliest. */
const TURNS = `SELECT q.*, q.rowid AS seq, max(q.due, coalesce(h.until, 0)) AS turn
  FROM sf_chat_queue q LEFT JOIN sf_chat_hold h ON h.channel = q.channel
  WHERE q.state = 'queued'`;

/** A backup leaves these out: a restore would post its messages again. */
export const isChatTable = (table: string): boolean => table.startsWith("sf_chat_");

/** A message an app posted, without its text. */
export interface ChatLogLine {
  id: string;
  channel: string;
  tag: string | null;
  at: string;
  /** `not_connected`: no admin gave the channel an address when it was its turn. */
  status: "queued" | "sent" | "failed" | "not_connected";
  attempts: number;
  reason: string | null;
}

/** Posts a body to the address of a channel; the tests answer in place of Slack and Teams. */
export type ChatPost = (address: string, body: unknown) => Promise<ChatAnswer>;

/** Posts to the tool itself. An address that sends elsewhere is not followed. */
export const postChat: ChatPost = async (address, body) => {
  try {
    const answer = await fetch(address, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    return chatAnswer(answer.status, answer.headers.get("retry-after"), await answer.text());
  } catch {
    // The error could name the address.
    return { posted: false, retry: true, after: null, reason: "unreachable" };
  }
};

type Sql = DurableObjectState["storage"]["sql"];

export class ChatQueue {
  readonly #sql: Sql;
  /** One wake at a time: two would post in the same channel at once. */
  #posting: Promise<void> = Promise.resolve();

  constructor(sql: Sql) {
    this.#sql = sql;
    for (const table of TABLES) sql.exec(table);
  }

  #rows(query: string, ...bindings: unknown[]): unknown[][] {
    return Array.from(this.#sql.exec(query, ...bindings).raw());
  }

  /** Keeps a message to post now; the same id is kept once. */
  add(message: OutgoingChat): void {
    if (this.#rows("SELECT 1 FROM sf_chat_queue WHERE id = ?", message.id).length > 0) return;
    const waiting = this.#rows("SELECT count(*) FROM sf_chat_queue WHERE state = 'queued'")[0]?.[0];
    if (Number(waiting) >= WAITING)
      throw new Failure(
        hostError("rate_limited", `${WAITING} messages already wait to be posted.`, {
          retry_after: 60,
        }),
      );
    const now = Date.now();
    this.#sql.exec(
      `INSERT INTO sf_chat_queue (id, channel, tag, created, due, state, message)
       VALUES (?, ?, ?, ?, ?, 'queued', ?)`,
      message.id,
      message.channel,
      message.tag ?? null,
      now,
      now,
      JSON.stringify(message),
    );
  }

  /** Drops the messages that wait: those of a version Forgeron stopped never leave. */
  drop(): void {
    this.#sql.exec(
      `UPDATE sf_chat_queue SET state = 'failed', due = NULL, message = NULL,
         reason = 'its version was stopped' WHERE state = 'queued'`,
    );
  }

  /** When the next message is due, in milliseconds; null when none waits. */
  nextDue(): number | null {
    const due = this.#rows(`SELECT min(turn) FROM (${TURNS})`)[0]?.[0];
    return typeof due === "number" ? due : null;
  }

  /** The latest messages first; never their text. */
  log(limit: number): ChatLogLine[] {
    return this.#rows(
      `SELECT id, channel, tag, created, state, attempts, reason FROM sf_chat_queue
       ORDER BY created DESC, rowid DESC LIMIT ?`,
      limit,
    ).map(([id, channel, tag, created, state, attempts, reason]) => ({
      id: String(id),
      channel: String(channel),
      tag: tag === null ? null : String(tag),
      at: new Date(Number(created)).toISOString(),
      status: state as ChatLogLine["status"],
      attempts: Number(attempts),
      reason: reason === null ? null : String(reason),
    }));
  }

  #settle(id: string, state: ChatLogLine["status"], reason: string | null): void {
    this.#sql.exec(
      "UPDATE sf_chat_queue SET state = ?, due = NULL, message = NULL, reason = ? WHERE id = ?",
      state,
      reason,
      id,
    );
  }

  /** Nothing more is posted in the channel until `at`. */
  #hold(channel: string, at: number): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO sf_chat_hold (channel, until) VALUES (?, ?)",
      channel,
      at,
    );
  }

  /** Posts the messages that are due; `address` opens the address of a channel. */
  postDue(
    post: ChatPost,
    address: (channel: string) => Promise<string | undefined>,
    origin: string | null,
  ): Promise<void> {
    const posted = this.#posting.then(() => this.#postDue(post, address, origin));
    this.#posting = posted.catch(() => undefined);
    return posted;
  }

  async #postDue(
    post: ChatPost,
    address: (channel: string) => Promise<string | undefined>,
    origin: string | null,
  ): Promise<void> {
    this.#sql.exec(
      "DELETE FROM sf_chat_queue WHERE state <> 'queued' AND created < ?",
      Date.now() - KEEP_MS,
    );
    for (let done = 0; done < BATCH; done += 1) {
      const [row] = this.#rows(
        `SELECT id, channel, attempts, message FROM (${TURNS}) WHERE turn <= ? ORDER BY seq LIMIT 1`,
        Date.now(),
      );
      if (row === undefined) return;
      const id = String(row[0]);
      const channel = String(row[1]);
      const attempts = Number(row[2]) + 1;
      this.#sql.exec(
        "UPDATE sf_chat_queue SET due = ?, attempts = ? WHERE id = ?",
        Date.now() + LEASE_MS,
        attempts,
        id,
      );
      const to = await address(channel);
      const tool = to === undefined ? null : chatTool(to);
      if (to === undefined || tool === null) {
        this.#settle(id, "not_connected", null);
        continue;
      }
      const message = JSON.parse(String(row[3])) as OutgoingChat;
      const answer = await post(to, chatBody(tool, message, origin));
      this.#hold(channel, Date.now() + PACE_MS);
      if (answer.posted) {
        this.#settle(id, "sent", null);
        continue;
      }
      const minutes = RETRY_MINUTES[attempts - 1];
      if (!answer.retry || minutes === undefined) {
        this.#settle(id, "failed", answer.reason);
        continue;
      }
      const again = Date.now() + (answer.after === null ? minutes * 60_000 : answer.after * 1000);
      if (answer.after !== null) this.#hold(channel, again);
      this.#sql.exec(
        "UPDATE sf_chat_queue SET due = ?, reason = ? WHERE id = ?",
        again,
        answer.reason,
        id,
      );
    }
  }
}
