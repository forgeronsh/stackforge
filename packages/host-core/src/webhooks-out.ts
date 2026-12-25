/**
 * Webhooks an app sends: an event of the manifest marked `webhook`, to the addresses an admin
 * gave for it. In the format of Standard Webhooks, so that who receives them has a library to
 * check them, and another Stackforge app needs only `on.webhook({ secret })`.
 *
 * `crates/sf-host/src/webhooks_out.rs` is the same in Rust; `fixtures/webhooks/sent.json` holds
 * both to the same bytes.
 */
import { fromBase64, toBase64, utf8 } from "./bytes.ts";
import type { OutsideRequest } from "./http.ts";

/** How long the secret before still signs, once an admin replaced it, in seconds. */
export const OLD_SECRET_SECONDS = 86_400;
const SECRET_PREFIX = "whsec_";

/** Where a webhook goes. */
export interface WebhookTarget {
  url: string;
  /** The one in use, then the one before while it still signs. */
  secrets: readonly string[];
}

/** What came of one try, for the admin: `status` is null when nobody answered. */
export interface WebhookTry {
  at: string;
  status: number | null;
}

/** The addresses an admin gave for the events of one app, kept by its Organization. */
export interface WebhookTargets {
  /** The ids of those that listen to `event`. */
  listening(event: string): string[] | Promise<string[]>;
  /** Null: removed, stopped, or no longer listening to it. */
  open(id: string, event: string): WebhookTarget | null | Promise<WebhookTarget | null>;
  /** Keeps the last try. A 410 says that nobody will listen there again: it is stopped. */
  tried(id: string, tried: WebhookTry): void | Promise<void>;
}

export interface WebhookMessage {
  event: string;
  id: string;
  at: string;
  payload: unknown;
}

/** A new secret: 32 random bytes. */
export function newWebhookSecret(): string {
  return `${SECRET_PREFIX}${toBase64(crypto.getRandomValues(new Uint8Array(32)))}`;
}

/** The request that carries `message` to `target`, signed at `now` (milliseconds). */
export async function webhookRequest(
  { url, secrets }: WebhookTarget,
  { event, id, at, payload }: WebhookMessage,
  now: number,
): Promise<OutsideRequest> {
  const body = JSON.stringify({ type: event, timestamp: at, data: payload });
  const seconds = String(Math.floor(now / 1000));
  const signatures = await Promise.all(
    secrets.map(async (secret) => {
      const key = await crypto.subtle.importKey(
        "raw",
        fromBase64(secret.slice(SECRET_PREFIX.length)) as never,
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const signed = utf8(`${id}.${seconds}.${body}`);
      return `v1,${toBase64(new Uint8Array(await crypto.subtle.sign("HMAC", key, signed as never)))}`;
    }),
  );
  return {
    url,
    method: "POST",
    headers: [
      { name: "content-type", value: "application/json" },
      { name: "user-agent", value: "Stackforge" },
      { name: "webhook-id", value: id },
      { name: "webhook-timestamp", value: seconds },
      { name: "webhook-signature", value: signatures.join(" ") },
    ],
    body: utf8(body),
  };
}
