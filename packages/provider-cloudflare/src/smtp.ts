/**
 * An Organization's own mail server: the apps write from its domain through the account an admin
 * gives (submission, RFC 6409). Always over TLS: from the first byte on port 465, after STARTTLS
 * on any other. A Worker reaches no port 25, and needs none.
 */
import { toBase64, utf8 } from "@stackforge/host-core";

/** Where an app's mails leave from, but the password (in the Vault). */
export interface MailSender {
  /** The address the mails come from. */
  email: string;
  host: string;
  port: number;
  user: string;
}

/** What is used of a socket of `cloudflare:sockets`. */
export interface MailSocket {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  /** The same connection, encrypted from now on. */
  startTls(): MailSocket;
  close(): Promise<unknown>;
}

export type MailConnect = (where: { host: string; port: number; tls: boolean }) => MailSocket;

/** Where it stopped: what an admin has to look at. */
export type SmtpStep = "connect" | "tls" | "account" | "sender" | "recipient" | "content";

/** Why a mail did not leave, in the server's words. */
export class SmtpError extends Error {
  readonly step: SmtpStep;
  /** Whether the same mail can pass later. */
  readonly retry: boolean;
  /** The server's code, `0` when it said nothing: what a log may hold, without an address. */
  readonly status: number;

  constructor(step: SmtpStep, message: string, retry: boolean, status = 0) {
    super(message);
    this.step = step;
    this.retry = retry;
    this.status = status;
  }
}

/** A recipient the server refused. */
export interface Refused {
  email: string;
  reason: string;
  /** The address does not exist: no app writes there any more. */
  missing: boolean;
}

/** Whether an answer says that the address does not exist (RFC 3463), not that it refuses us. */
export const noSuchAddress = (reason: string): boolean =>
  /(?<![\d.])5\.1\.(?:[0-6]|10)(?![\d.]*\d)/.test(reason);

/** The longest the server may think about one answer; the end of a mail takes longer. */
const ANSWER_MS = 60_000;
const CONTENT_MS = 5 * 60_000;
const ANSWER_BYTES = 64 * 1024;
const WRITE_BYTES = 64 * 1024;

interface Answer {
  status: number;
  lines: string[];
  /** On one line, for a person. */
  text: string;
}

/** One connection: a command, then its answer. */
class Conversation {
  #socket: MailSocket;
  #reader: ReadableStreamDefaultReader<Uint8Array>;
  #writer: WritableStreamDefaultWriter<Uint8Array>;
  #kept = "";
  /** Where the conversation is, for what breaks without an answer. */
  step: SmtpStep = "connect";

  constructor(socket: MailSocket) {
    this.#socket = socket;
    this.#reader = socket.readable.getReader();
    this.#writer = socket.writable.getWriter();
  }

  async #within<T>(work: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("the server did not answer in time")), ms);
    });
    try {
      return await Promise.race([work, late]);
    } catch (error) {
      if (error instanceof SmtpError) throw error;
      throw new SmtpError(this.step, error instanceof Error ? error.message : String(error), true);
    } finally {
      clearTimeout(timer);
    }
  }

  async #answer(): Promise<Answer> {
    const lines: string[] = [];
    for (;;) {
      const end = this.#kept.indexOf("\n");
      if (end === -1) {
        const { value, done } = await this.#reader.read();
        if (done) throw new Error("the server closed the connection");
        this.#kept += Array.from(value, (byte) => String.fromCharCode(byte)).join("");
        if (this.#kept.length > ANSWER_BYTES) throw new Error("the server's answer never ends");
        continue;
      }
      const said = this.#kept.slice(0, end).replace(/\r$/, "");
      this.#kept = this.#kept.slice(end + 1);
      if (!/^\d{3}(?:[ -]|$)/.test(said)) throw new Error("it is not a mail server that answers");
      lines.push(said.slice(4));
      if (lines.length > 200) throw new Error("the server's answer never ends");
      if (said[3] !== "-") {
        const status = Number(said.slice(0, 3));
        const text = `${status} ${lines.join(" ")}`.replace(/[^\x20-\x7e]/g, " ").slice(0, 500);
        return { status, lines, text };
      }
    }
  }

  answer(ms = ANSWER_MS): Promise<Answer> {
    return this.#within(this.#answer(), ms);
  }

  say(command: string): Promise<Answer> {
    return this.#within(
      this.#writer.write(utf8(`${command}\r\n`)).then(() => this.#answer()),
      ANSWER_MS,
    );
  }

  /** The mail, then its answer. */
  content(eml: string): Promise<Answer> {
    // A line that starts with a dot would end the mail there.
    const bytes = utf8(`${eml.replace(/^\./gm, "..")}${eml.endsWith("\r\n") ? "" : "\r\n"}.\r\n`);
    const write = async () => {
      for (let at = 0; at < bytes.length; at += WRITE_BYTES)
        await this.#writer.write(bytes.subarray(at, at + WRITE_BYTES));
      return this.#answer();
    };
    return this.#within(write(), CONTENT_MS);
  }

  encrypt(): void {
    // What came in clear after the answer is somebody else's, on the way.
    if (this.#kept !== "") throw new SmtpError("tls", "the connection was tampered with", true);
    this.#reader.releaseLock();
    this.#writer.releaseLock();
    this.#socket = this.#socket.startTls();
    this.#reader = this.#socket.readable.getReader();
    this.#writer = this.#socket.writable.getWriter();
  }

  close(): void {
    this.#socket.close().catch(() => undefined);
  }
}

/** Refuses anything but `status`; 4xx passes later, and so does what an admin can repair. */
function expect(answer: Answer, status: number, step: SmtpStep, repaired = false): void {
  if (answer.status === status) return;
  const later = answer.status < 500 || repaired;
  throw new SmtpError(step, answer.text, later, answer.status);
}

async function hello(talk: Conversation, name: string): Promise<Map<string, string>> {
  const answer = await talk.say(`EHLO ${name}`);
  expect(answer, 250, talk.step, true);
  return new Map(
    answer.lines.slice(1).map((said) => {
      const [word = "", ...rest] = said.trim().toUpperCase().split(/\s+/);
      return [word, rest.join(" ")];
    }),
  );
}

async function signIn(talk: Conversation, methods: string, user: string, password: string) {
  const known = methods.split(" ");
  const said = (text: string) => toBase64(utf8(text));
  let answer: Answer;
  if (known.includes("PLAIN"))
    answer = await talk.say(`AUTH PLAIN ${said(`\0${user}\0${password}`)}`);
  else if (known.includes("LOGIN")) {
    expect(await talk.say("AUTH LOGIN"), 334, "account", true);
    expect(await talk.say(said(user)), 334, "account", true);
    answer = await talk.say(said(password));
  } else throw new SmtpError("account", "the server takes no password for this account", true);
  // A refused password is the admin's to repair: the mail waits for it.
  expect(answer, 235, "account", true);
}

/** An address as a command takes it: nothing in it ends the command. */
const path = (email: string) => (/^[^\s<>@\p{Cc}]+@[^\s<>@\p{Cc}]+$/u.test(email) ? email : null);

/**
 * Hands a mail to the server of `sender`, for `recipients`. Throws an `SmtpError` when nobody
 * gets it for a reason that is not theirs; gives back those the server refused.
 */
export async function sendBySmtp(
  connect: MailConnect,
  sender: MailSender,
  password: string,
  recipients: readonly string[],
  eml: string,
): Promise<Refused[]> {
  const { host, port, email, user } = sender;
  const tls = port === 465;
  const name = email.split("@").at(-1) ?? host;
  let talk: Conversation;
  try {
    talk = new Conversation(connect({ host, port, tls }));
  } catch (error) {
    throw new SmtpError("connect", error instanceof Error ? error.message : String(error), true);
  }
  try {
    expect(await talk.answer(), 220, "connect", true);
    let offers = await hello(talk, name);
    if (!tls) {
      talk.step = "tls";
      if (!offers.has("STARTTLS"))
        throw new SmtpError("tls", "the server does not encrypt the connection (STARTTLS)", true);
      expect(await talk.say("STARTTLS"), 220, "tls", true);
      talk.encrypt();
      offers = await hello(talk, name);
    }
    talk.step = "account";
    await signIn(talk, offers.get("AUTH") ?? "", user, password);

    talk.step = "sender";
    const from = path(email);
    if (from === null) throw new SmtpError("sender", "the address is malformed", false);
    const plain = [from, ...recipients].every((address) => /^[\x21-\x7e]+$/.test(address));
    const wide = !plain && offers.has("SMTPUTF8") ? " SMTPUTF8" : "";
    // An account that may not write from this address is the admin's to repair too.
    expect(await talk.say(`MAIL FROM:<${from}>${wide}`), 250, "sender", true);

    talk.step = "recipient";
    const refused: (Refused & { status: number })[] = [];
    for (const recipient of recipients) {
      const to = path(recipient);
      const answer =
        to === null || (wide === "" && !/^[\x21-\x7e]+$/.test(to))
          ? { status: 553, text: "553 the server cannot write to this address" }
          : await talk.say(`RCPT TO:<${to}>`);
      if (answer.status === 250 || answer.status === 251 || answer.status === 252) continue;
      const { status, text: reason } = answer;
      refused.push({ email: recipient, status, reason, missing: noSuchAddress(reason) });
    }
    const [first] = refused;
    if (first !== undefined && refused.length === recipients.length) {
      // Nobody: the whole mail is tried again while one of them may take it later.
      const later = refused.find(({ status }) => status < 500);
      if (later !== undefined) throw new SmtpError("recipient", later.reason, true, later.status);
      return refused;
    }

    talk.step = "content";
    expect(await talk.say("DATA"), 354, "content");
    expect(await talk.content(eml), 250, "content");
    // The mail is theirs: whatever happens to the goodbye.
    await talk.say("QUIT").catch(() => undefined);
    return refused;
  } finally {
    talk.close();
  }
}
