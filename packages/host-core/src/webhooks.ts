/**
 * Webhooks: what another service posts at `/_sf/hooks/<name>` of an app. The host checks who
 * sent it before anything of the app runs, on the bytes as they came, and keeps the delivery as
 * a run (`work.ts`): the service gets its answer once it cannot be lost any more.
 *
 * `crates/sf-host/src/webhooks.rs` is the same in Rust; `fixtures/webhooks/` holds both to the
 * same answers.
 */
import type { Webhook } from "@stackforge/contracts/manifest";

import { fromBase64, utf8 } from "./bytes.ts";

/** Where an app's webhooks are received; the name of the trigger follows. */
export const WEBHOOKS_PATH = "/_sf/hooks/";
/** The largest delivery taken, in bytes. */
export const WEBHOOK_BYTES = 1_048_576;

export interface Delivery {
  method: string;
  /** Of the address, without the `?`. */
  query: string;
  /** By lowercase name. */
  headers: Readonly<Record<string, string>>;
  body: Uint8Array;
}

/** What a trigger gets of a delivery. */
export interface Received {
  /** The service's own id of the delivery: the same one sent again starts nothing. */
  id: string | null;
  /** What happened, in the service's words: `invoice.paid`, `issues.opened`. */
  event: string | null;
  data: unknown;
}

export interface WebhookAnswer {
  status: number;
  /** Plain text: a sentence, or what the service asked to hear back. */
  text: string;
  /** Present: to keep as a run before answering. */
  received?: Received;
}

/** How old a signed delivery may be, and how far ahead its clock: a copy sent later is refused. */
const TOLERANCE_SECONDS = 300;

const answer = (status: number, text: string): WebhookAnswer => ({ status, text });

/** Checks one delivery: who sent it, and what to do with it. */
export async function receiveWebhook(
  webhook: Webhook,
  secret: string,
  delivery: Delivery,
  now: number,
): Promise<WebhookAnswer> {
  const { provider } = webhook;
  if (provider === "microsoft-graph") {
    // Asked when the subscription is made, before anything can be signed.
    const token = new URLSearchParams(delivery.query).get("validationToken");
    if (token !== null) return answer(200, token);
  }
  if (delivery.method !== "POST") return answer(405, "Send a webhook with POST.");
  if (delivery.body.length > WEBHOOK_BYTES)
    return answer(413, `A webhook holds at most ${WEBHOOK_BYTES} bytes.`);
  const header = (name: string) => delivery.headers[name] ?? "";
  const data = parse(delivery.body, header("content-type"));
  const known =
    provider === "microsoft-graph"
      ? fromGraph(data, secret)
      : await isSigned(webhook, secret, delivery, now);
  if (!known) return answer(401, "The signature of this webhook is missing, wrong or too old.");
  if (data === undefined) return answer(400, "This webhook is neither JSON nor a form.");

  const of = (field: string) => {
    const value = isObject(data) ? data[field] : undefined;
    return typeof value === "string" && value !== "" ? value : null;
  };
  let id: string | null;
  let event: string | null;
  switch (provider) {
    case "stripe":
      [id, event] = [of("id"), of("type")];
      break;
    case "github": {
      const [name, action] = [header("x-github-event"), of("action")];
      // Sent once, when the webhook is made.
      if (name === "ping") return answer(200, "Ready.");
      id = header("x-github-delivery");
      event = action === null ? name : `${name}.${action}`;
      break;
    }
    case "slack": {
      const challenge = of("challenge");
      if (of("type") === "url_verification" && challenge !== null) return answer(200, challenge);
      const inner = isObject(data) && isObject(data.event) ? data.event.type : undefined;
      id = of("event_id");
      event = typeof inner === "string" ? inner : of("type");
      break;
    }
    case "shopify":
      [id, event] = [header("x-shopify-webhook-id"), header("x-shopify-topic")];
      break;
    case "microsoft-graph":
      [id, event] = [null, null];
      break;
    case "hmac":
      id = webhook.signature?.id === undefined ? null : header(webhook.signature.id);
      event = of("type");
      break;
    default:
      [id, event] = [header("webhook-id"), of("type")];
  }
  id = id === "" ? null : (id?.slice(0, 256) ?? null);
  event = event === "" ? null : event;
  if (!isWanted(webhook.events, event)) return answer(200, "Not an event this app listens to.");
  return { ...answer(200, "Received."), received: { id, event, data } };
}

/** `issues` names every `issues.<action>` as well. */
function isWanted(events: readonly string[] | undefined, event: string | null): boolean {
  if (events === undefined) return true;
  return event !== null && events.some((name) => event === name || event.startsWith(`${name}.`));
}

async function isSigned(
  { provider, signature }: Webhook,
  secret: string,
  { headers, body }: Delivery,
  now: number,
): Promise<boolean> {
  const header = (name: string) => headers[name] ?? "";
  const fresh = (seconds: string) =>
    /^\d{1,12}$/.test(seconds) && Math.abs(now / 1000 - Number(seconds)) <= TOLERANCE_SECONDS;
  const signed = (key: Uint8Array, before: string, given: (Uint8Array | null)[]) =>
    matches(key, joined(utf8(before), body), given);
  const key = utf8(secret);
  switch (provider) {
    case "stripe": {
      const parts = header("stripe-signature")
        .split(",")
        .map((part) => part.trim().split("="));
      const at = parts.find(([name]) => name === "t")?.[1] ?? "";
      const given = parts.filter(([name]) => name === "v1").map(([, value]) => hex(value ?? ""));
      return fresh(at) && signed(key, `${at}.`, given);
    }
    case "github":
      return signed(key, "", [hex(after(header("x-hub-signature-256"), "sha256="))]);
    case "slack": {
      const at = header("x-slack-request-timestamp");
      const given = [hex(after(header("x-slack-signature"), "v0="))];
      return fresh(at) && signed(key, `v0:${at}:`, given);
    }
    case "shopify":
      return signed(key, "", [base64(header("x-shopify-hmac-sha256"))]);
    case "hmac": {
      if (signature === undefined) return false;
      const given = after(header(signature.header), signature.prefix ?? "");
      return signed(key, "", [signature.encoding === "base64" ? base64(given) : hex(given)]);
    }
    case "standard": {
      const [id, at] = [header("webhook-id"), header("webhook-timestamp")];
      const own = base64(secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret);
      const given = header("webhook-signature")
        .split(" ")
        .map((part) => base64(after(part, "v1,")));
      return own !== null && id !== "" && fresh(at) && signed(own, `${id}.${at}.`, given);
    }
    default:
      return false;
  }
}

/** Microsoft Graph signs nothing: every notification repeats the secret of the subscription. */
function fromGraph(data: unknown, secret: string): boolean {
  const list = isObject(data) ? data.value : undefined;
  return (
    secret !== "" &&
    Array.isArray(list) &&
    list.length > 0 &&
    list.every(
      (one) =>
        isObject(one) &&
        typeof one.clientState === "string" &&
        same(utf8(one.clientState), utf8(secret)),
    )
  );
}

async function matches(
  key: Uint8Array,
  message: Uint8Array,
  given: (Uint8Array | null)[],
): Promise<boolean> {
  if (key.length === 0) return false;
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const own = await crypto.subtle.importKey("raw", key as never, algorithm, false, ["sign"]);
  const wanted = new Uint8Array(await crypto.subtle.sign("HMAC", own, message as never));
  return given.some((one) => one !== null && same(one, wanted));
}

/** In a time that does not tell where they differ. */
function same(a: Uint8Array, b: Uint8Array): boolean {
  let differs = a.length ^ b.length;
  for (let i = 0; i < b.length; i += 1) differs |= (a[i] ?? 0) ^ b[i]!;
  return differs === 0;
}

function joined(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** What follows `prefix`; nothing when it is not there. */
const after = (value: string, prefix: string) =>
  value.startsWith(prefix) ? value.slice(prefix.length) : "";

const hex = (value: string): Uint8Array | null =>
  /^([0-9a-f]{2})+$/i.test(value)
    ? Uint8Array.from(value.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16))
    : null;

const base64 = (value: string): Uint8Array | null =>
  /^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value) && value !== ""
    ? fromBase64(value)
    : null;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The body as data: JSON, or the fields of a form (Slack's commands). */
function parse(body: Uint8Array, type: string): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return undefined;
  }
  if (type.toLowerCase().startsWith("application/x-www-form-urlencoded"))
    return Object.fromEntries(new URLSearchParams(text));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
