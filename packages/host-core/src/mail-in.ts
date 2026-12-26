/** A mail received at an address of an app: who may write, and what its trigger is given. */
import type { MailReceivedTrigger, MailTrigger } from "@stackforge/contracts/manifest";

import { byteLength, fromUtf8, utf8 } from "./bytes.ts";
import { sha256 } from "./digest.ts";
import { replyOf, safeHtml, textOfHtml } from "./mail-text.ts";

export interface Mailbox {
  email: string;
  name?: string;
}

/** What the sender's domain proved, in the words of `Authentication-Results`: `pass`, `fail`, … */
export interface MailAuth {
  spf: string;
  dkim: string;
  dmarc: string;
}

/** A mail as the host's door read it, before anything is decided. */
export interface IncomingMail {
  /** The part of the address that names what is written to: `support`, or `r-…`. */
  box: string;
  /** What followed `+` in the address. */
  tag: string | null;
  /** The sender the server gave (`MAIL FROM`); empty for a mail that tells of another one. */
  envelopeFrom: string | null;
  from: Mailbox;
  to: Mailbox[];
  cc: Mailbox[];
  replyTo: Mailbox | null;
  subject: string;
  text: string | null;
  html: string | null;
  /** By lowercase name. */
  headers: Readonly<Record<string, string>>;
  auth: MailAuth;
  attachments: {
    filename: string | null;
    contentType: string;
    content: Uint8Array;
    inlineId: string | null;
  }[];
  /** The bytes of the whole mail, as it came. */
  size: number;
}

/**
 * What the part before the `@` says: `support.helpdesk-moreau+paris` is the box `support` of
 * `helpdesk-moreau`, with the tag `paris`. Without a dot, no box: the address an app sends from.
 */
export function readAddress(local: string): { box: string; app: string; tag: string | null } {
  const [name = "", ...tag] = local.split("+");
  const dot = name.indexOf(".");
  const [box, app] = dot < 0 ? ["", name] : [name.slice(0, dot), name.slice(dot + 1)];
  return {
    box: box.toLowerCase(),
    app: app.toLowerCase(),
    tag: tag.length === 0 ? null : tag.join("+").slice(0, 200),
  };
}

/** What the trigger is given (`ReceivedMail` of the SDK). */
export interface ReceivedMail {
  id: string;
  receivedAt: string;
  address: string;
  tag?: string;
  thread?: string;
  from: Mailbox;
  verified: boolean;
  person?: string;
  auth: MailAuth;
  to: Mailbox[];
  cc: Mailbox[];
  replyTo?: Mailbox;
  subject: string;
  text: string;
  reply: string;
  html?: string;
  attachments: {
    filename: string;
    contentType: string;
    size: number;
    key: string | null;
    inlineId?: string;
  }[];
  messageId?: string;
  headers: Record<string, string>;
}

/**
 * What the sender's server is told. `accepted`: it is kept, or dropped on purpose. Refused: for
 * good, or `later` when the same mail may pass then.
 */
export type MailAnswer = { accepted: true } | { accepted: false; later: boolean; reason: string };

/** Mails an app may receive in a day: past it, the sender's server is asked to come back. */
export const MAILS_RECEIVED_A_DAY = 1000;
/** What an app may answer by itself to one address in a day: two robots must not write for ever. */
export const AUTO_ANSWERS_A_DAY = 20;

/** The bytes of text and of HTML handed over; what is longer is cut. */
const TEXT_BYTES = 262_144;
const HTML_BYTES = 524_288;
const HEADERS = 100;
const HEADER_CHARS = 2000;

/** Absence messages, mailing robots, and mails that tell of a mail: nobody wrote them. */
export function isAutomatic({ headers, envelopeFrom }: IncomingMail): boolean {
  const auto = headers["auto-submitted"]?.trim().toLowerCase();
  return (
    envelopeFrom === "" ||
    (auto !== undefined && !/^no\b/.test(auto)) ||
    /^(bulk|junk|list|auto_reply)\b/i.test(headers["precedence"]?.trim() ?? "") ||
    headers["x-autoreply"] !== undefined ||
    headers["x-autorespond"] !== undefined
  );
}

export const receivedTrigger = (
  triggers: Readonly<Record<string, MailTrigger>>,
  address: string,
): [string, MailReceivedTrigger] | undefined => {
  for (const [name, trigger] of Object.entries(triggers))
    if (trigger.on === "received" && trigger.address === address) return [name, trigger];
  return undefined;
};

/** The addresses the app receives mail at. */
export const receivedAddresses = (triggers: Readonly<Record<string, MailTrigger>>): string[] =>
  Object.values(triggers).flatMap((t) => (t.on === "received" ? [t.address] : []));

/**
 * Why this sender may not write there, or null. An answer to a mail of the app (`answered`) came
 * by an address only its recipients know: who may write first is not asked again.
 */
export function refusalOf(
  mail: IncomingMail,
  trigger: MailReceivedTrigger,
  sender: { verified: boolean; person: string | undefined },
  answered: boolean,
): string | null {
  if (mail.size > trigger.max_bytes)
    return `This address takes mails of at most ${trigger.max_bytes} bytes.`;
  if (trigger.unverified === "reject" && !sender.verified)
    return "This address takes mails only from senders whose domain proves them (DMARC).";
  if (answered || trigger.from === "anyone") return null;
  const domain = mail.from.email.toLowerCase().split("@").at(-1) ?? "";
  const allowed =
    trigger.from === "members"
      ? sender.person !== undefined
      : (trigger.domains ?? []).some((d) => domain === d || domain.endsWith(`.${d}`));
  return allowed ? null : "This address does not take mails from you.";
}

/** The same mail sent again has the same id; one that names itself in no way is always new. */
export function receivedId(mail: IncomingMail): string {
  const messageId = mail.headers["message-id"]?.trim();
  if (messageId === undefined || messageId === "")
    return `rcv_${crypto.randomUUID().replaceAll("-", "")}`;
  const parts = [mail.box, mail.tag, mail.from.email.toLowerCase(), messageId];
  return `rcv_${sha256(JSON.stringify(parts)).slice(7, 39)}`;
}

const cut = (text: string, bytes: number): string =>
  byteLength(text) <= bytes ? text : fromUtf8(utf8(text).subarray(0, bytes)).replace(/\ufffd$/, "");

/** A file name with nothing that means a folder, a drive or a command. */
export const fileNameOf = (given: string | null, n: number): string => {
  const name = (given ?? "").replace(/[\p{Cc}/\\:*?"<>|]+/gu, "-").trim();
  return name.replace(/^\.+/, "").slice(0, 120) || `attachment-${n}`;
};

/** The mail as the app reads it, its files left to the host. */
export function receivedMail(
  mail: IncomingMail,
  is: Pick<ReceivedMail, "id" | "receivedAt" | "address" | "verified" | "attachments"> & {
    thread: string | null;
    person: string | undefined;
  },
): ReceivedMail {
  const { thread, person, attachments, ...rest } = is;
  const html = mail.html === null ? null : safeHtml(cut(mail.html, HTML_BYTES));
  const written = mail.text?.trim() ? mail.text : html === null ? "" : textOfHtml(html);
  const text = cut(written, TEXT_BYTES);
  const messageId = mail.headers["message-id"]?.trim();
  return {
    ...rest,
    ...(mail.tag === null ? {} : { tag: mail.tag }),
    ...(thread === null ? {} : { thread }),
    from: mail.from,
    ...(person === undefined ? {} : { person }),
    auth: mail.auth,
    to: mail.to.slice(0, 100),
    cc: mail.cc.slice(0, 100),
    ...(mail.replyTo === null ? {} : { replyTo: mail.replyTo }),
    subject: mail.subject.slice(0, 998),
    text,
    reply: replyOf(text),
    ...(html === null ? {} : { html }),
    attachments,
    ...(messageId === undefined || messageId === "" ? {} : { messageId }),
    headers: Object.fromEntries(
      Object.entries(mail.headers)
        .slice(0, HEADERS)
        .map(([name, value]) => [name, value.slice(0, HEADER_CHARS)]),
    ),
  };
}
