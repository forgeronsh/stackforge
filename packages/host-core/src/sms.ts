/**
 * Text messages, sent through the Organization's own account at OVHcloud or Twilio. Here is what
 * does not depend on the host: how many messages a text is billed as, what to ask the provider,
 * and what its answers mean. `sms.rs` of `sf-serve` does the same; `fixtures/sms/` says what is
 * expected of both.
 */
import type { operations } from "@stackforge/contracts/host-api";
import type { z } from "zod";

/** A text message of an app, as the host keeps it until the provider takes it. */
export interface OutgoingSms {
  id: string;
  /** The whole number: the app may not know it (`to: { person }`). */
  to: string;
  text: string;
  tag: string | null;
  parts: number;
}

export type SmsState = NonNullable<z.output<(typeof operations)["sms.get"]["result"]>["sms"]>;

/** The Organization's account at a provider. All of it stays in the Vault. */
export type SmsAccount =
  | {
      provider: "ovh";
      /** The SMS account (`sms-ab12345-1`). */
      service: string;
      application: string;
      secret: string;
      consumer: string;
      sender: string;
    }
  | {
      provider: "twilio";
      /** `AC…`, then an API key of it (`SK…`) and its secret. */
      account: string;
      key: string;
      secret: string;
      /** A number of the account, a name, or a messaging service (`MG…`). */
      sender: string;
    };

const field = (value: unknown, form: RegExp) => typeof value === "string" && form.test(value);
const SECRET = /^[\x21-\x7e]{1,200}$/;
/** What people see as the sender: up to 11 letters and digits, a letter at least. */
const NAME = /^(?=.*[A-Za-z])[A-Za-z0-9]{3,11}$/;
const NUMBER = /^\+[1-9][0-9]{6,14}$/;

/** The account in `given`; null when something is missing or cannot be one. */
export function smsAccount(given: unknown): SmsAccount | null {
  if (given === null || typeof given !== "object") return null;
  const a = given as Record<string, unknown>;
  const has = (forms: Record<string, RegExp>) =>
    Object.entries(forms).every(([name, form]) => field(a[name], form));
  const kept = (...names: string[]) =>
    Object.fromEntries(["provider", ...names].map((name) => [name, a[name]])) as never;
  if (a["provider"] === "ovh") {
    const fine = has({
      service: /^sms-[a-z0-9-]{1,40}$/,
      application: /^[A-Za-z0-9]{1,64}$/,
      secret: SECRET,
      consumer: /^[A-Za-z0-9]{1,64}$/,
      sender: NAME,
    });
    return fine ? kept("service", "application", "secret", "consumer", "sender") : null;
  }
  if (a["provider"] === "twilio") {
    const sender = [NAME, NUMBER, /^MG[0-9a-f]{32}$/].some((form) => field(a["sender"], form));
    const fine = has({ account: /^AC[0-9a-f]{32}$/, key: /^SK[0-9a-f]{32}$/, secret: SECRET });
    return fine && sender ? kept("account", "key", "secret", "sender") : null;
  }
  return null;
}

/** The start of the numbers of a country, or of a part of it: `+33`, `+1514`. */
export const isPrefix = (prefix: string): boolean => /^\+[1-9][0-9]{0,6}$/.test(prefix);

/** A number as a list shows it: its country and its last digits. */
export const maskedNumber = (number: string): string =>
  `${number.slice(0, 3)}${"•".repeat(Math.max(number.length - 5, 0))}${number.slice(-2)}`;

/** The GSM alphabet (3GPP TS 23.038), then what takes two places in it. */
const GSM = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡" +
    "ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);
const GSM_TWICE = new Set("\f^{}\\[~]|€");

/** How a text leaves: in the GSM alphabet or not, and in how many messages. */
export function smsParts(text: string): { gsm: boolean; parts: number } {
  let size = 0;
  for (const c of text) {
    if (GSM.has(c)) size += 1;
    else if (GSM_TWICE.has(c)) size += 2;
    else {
      const units = text.length;
      return { gsm: false, parts: units <= 70 ? 1 : Math.ceil(units / 67) };
    }
  }
  return { gsm: true, parts: size <= 160 ? 1 : Math.ceil(size / 153) };
}

export interface SmsRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

/** OVHcloud signs each call with the account's keys and the time, in seconds. */
async function ovh(
  account: SmsAccount & { provider: "ovh" },
  method: SmsRequest["method"],
  path: string,
  body: string,
  now: number,
): Promise<SmsRequest> {
  const url = `https://eu.api.ovh.com/1.0/sms/${account.service}${path}`;
  const signed = [account.secret, account.consumer, method, url, body, now].join("+");
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(signed));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return {
    method,
    url,
    headers: {
      "content-type": "application/json",
      "x-ovh-application": account.application,
      "x-ovh-consumer": account.consumer,
      "x-ovh-timestamp": String(now),
      "x-ovh-signature": `$1$${hex}`,
    },
    body: method === "GET" ? null : body,
  };
}

function twilio(
  account: SmsAccount & { provider: "twilio" },
  path: string,
  form: Record<string, string> | null,
): SmsRequest {
  const headers = { authorization: `Basic ${btoa(`${account.key}:${account.secret}`)}` };
  const url = `https://api.twilio.com/2010-04-01/Accounts/${account.account}/${path}`;
  return form === null
    ? { method: "GET", url, headers, body: null }
    : {
        method: "POST",
        url,
        headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
      };
}

/** Past it, a phone that was off does not get the message: it would be old news. */
const VALID_HOURS = 6;

/** What to ask the provider to send a message; `now` in seconds. */
export async function smsRequest(
  account: SmsAccount,
  { to, text }: { to: string; text: string },
  now: number,
): Promise<SmsRequest> {
  if (account.provider === "twilio")
    return twilio(account, "Messages.json", {
      To: to,
      ...(account.sender.startsWith("MG")
        ? { MessagingServiceSid: account.sender }
        : { From: account.sender }),
      Body: text,
      ValidityPeriod: String(VALID_HOURS * 3600),
    });
  const body = JSON.stringify({
    charset: "UTF-8",
    class: "phoneDisplay",
    coding: smsParts(text).gsm ? "7bit" : "8bit",
    message: text,
    // Said only to be true: these messages sell nothing.
    noStopClause: true,
    priority: "high",
    receivers: [to],
    sender: account.sender,
    senderForResponse: false,
    validityPeriod: VALID_HOURS * 60,
  });
  return ovh(account, "POST", "/jobs", body, now);
}

/** What a provider says of a message it was asked to send. */
export type SmsAnswer =
  /** `ref`: its own name of the message, to ask what became of it. */
  | { taken: true; ref: string }
  /** `retry`: the same message may pass later. */
  | { taken: false; retry: boolean; reason: string };

function json(body: string): Record<string, unknown> {
  try {
    const read: unknown = JSON.parse(body);
    return read !== null && typeof read === "object" ? (read as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Why, in a word or a number of the provider: a whole sentence could hold the number written to. */
function reasonOf(account: SmsAccount, status: number, said: Record<string, unknown>): string {
  if (account.provider === "twilio" && typeof said["code"] === "number")
    return `Twilio ${said["code"]}`;
  const word = said["errorCode"];
  return typeof word === "string" && /^[A-Za-z_]{1,40}$/.test(word) ? word : `HTTP ${status}`;
}

export function smsAnswer(account: SmsAccount, status: number, body: string): SmsAnswer {
  const said = json(body);
  if (status < 200 || status >= 300)
    return {
      taken: false,
      retry: status === 408 || status === 429 || status >= 500,
      reason: reasonOf(account, status, said),
    };
  if (account.provider === "twilio") {
    const ref = said["sid"];
    return typeof ref === "string" && /^[A-Za-z0-9]{1,64}$/.test(ref)
      ? { taken: true, ref }
      : { taken: false, retry: false, reason: "no_answer" };
  }
  const ref = Array.isArray(said["ids"]) ? said["ids"][0] : undefined;
  return typeof ref === "number"
    ? { taken: true, ref: String(ref) }
    : { taken: false, retry: false, reason: "invalid_number" };
}

/** What to ask the provider to know what became of a message; `now` in seconds. */
export async function smsStateRequest(
  account: SmsAccount,
  ref: string,
  now: number,
): Promise<SmsRequest> {
  return account.provider === "twilio"
    ? twilio(account, `Messages/${ref}.json`, null)
    : ovh(account, "GET", `/outgoing/${ref}`, "", now);
}

/** What became of a message; null while it is on its way, or when the answer says nothing. */
export function smsOutcome(
  account: SmsAccount,
  status: number,
  body: string,
): { status: "delivered" | "failed"; reason: string | null } | null {
  if (status !== 200) return null;
  const said = json(body);
  if (account.provider === "twilio") {
    if (said["status"] === "delivered") return { status: "delivered", reason: null };
    if (said["status"] !== "undelivered" && said["status"] !== "failed") return null;
    const code = said["error_code"];
    return { status: "failed", reason: typeof code === "number" ? `Twilio ${code}` : null };
  }
  const [receipt, ptt] = [said["deliveryReceipt"], said["ptt"]];
  if (receipt === 1 || ptt === 4) return { status: "delivered", reason: null };
  if (receipt !== 2 && receipt !== 16) return null;
  return { status: "failed", reason: typeof ptt === "number" && ptt > 0 ? `OVH ptt ${ptt}` : null };
}
