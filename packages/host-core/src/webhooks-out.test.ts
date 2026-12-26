import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { webhookRequest, type WebhookMessage, type WebhookTarget } from "./webhooks-out.ts";

interface Case {
  target: WebhookTarget;
  message: WebhookMessage;
  now: number;
  headers: [string, string][];
  body: string;
}
const file = new URL("../../../fixtures/webhooks/sent.json", import.meta.url);
const cases = JSON.parse(readFileSync(file, "utf8")) as Case[];

it.each(cases)("writes and signs $message.id as in Rust", async (sent) => {
  const request = await webhookRequest(sent.target, sent.message, sent.now);
  expect(request.url).toBe(sent.target.url);
  expect(request.headers.map(({ name, value }) => [name, value])).toEqual(sent.headers);
  expect(new TextDecoder().decode(request.body ?? undefined)).toBe(sent.body);
});
