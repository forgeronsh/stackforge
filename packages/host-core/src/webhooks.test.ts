import { readFileSync } from "node:fs";

import type { Webhook } from "@stackforge/contracts/manifest";
import { describe, expect, it } from "vitest";

import { receiveWebhook, WEBHOOK_BYTES, type WebhookAnswer } from "./webhooks.ts";

interface Case {
  name: string;
  webhook: Webhook;
  secret: string;
  method: string;
  query: string;
  headers: Record<string, string>;
  body: string;
  now: number;
  expect: WebhookAnswer;
}
const file = new URL("../../../fixtures/webhooks/deliveries.json", import.meta.url);
const cases = JSON.parse(readFileSync(file, "utf8")) as Case[];

describe("receiveWebhook", () => {
  it.each(cases)("$name", async ({ webhook, secret, body, now, expect: wanted, ...rest }) => {
    const delivery = { ...rest, body: new TextEncoder().encode(body) };
    expect(await receiveWebhook(webhook, secret, delivery, now)).toEqual(wanted);
  });

  it("refuses a delivery too large before anything else", async () => {
    const { webhook, secret, now } = cases[0]!;
    const body = new Uint8Array(WEBHOOK_BYTES + 1);
    const answer = await receiveWebhook(
      webhook,
      secret,
      { method: "POST", query: "", headers: {}, body },
      now,
    );
    expect(answer.status).toBe(413);
  });
});
