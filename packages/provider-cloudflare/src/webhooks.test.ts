import { createHmac } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

/** An app that keeps in its kv what each paid invoice brought. */
const APP = `
import { app, on, query, trigger, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const billing = app({
  id: "local.billing",
  name: "Billing",
  modules: ["billing"],
  secrets: ["STRIPE_WEBHOOK_SECRET"],
  permissions: { "webhooks.receive": { level: "sensitive", why: "Know what is paid." } },
});

export const paid = trigger(
  {
    name: "invoice-paid",
    on: on.webhook({ provider: "stripe", secret: "STRIPE_WEBHOOK_SECRET", events: ["invoice"] }),
  },
  async ({ id, event, data }, { kv }) => {
    const seen = JSON.parse((await kv.get("seen")) ?? "[]");
    await kv.put("seen", JSON.stringify([...seen, [id, event, data.data.amount]]));
  },
);

export const seen = query(
  {
    name: "billing.seen",
    description: "What came.",
    access: "read",
    input: z.object({}),
    output: z.any(),
  },
  async (_, { kv }) => JSON.parse((await kv.get("seen")) ?? "[]"),
);
`;

const SECRET = "whsec_test";
let worker: Workerd;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }),
      SF_BACKUP_KEY: btoa("k".repeat(32)),
    },
    loaders: ["LOADER"],
  });
  await worker.fetch("/__test/open?host=acme/local.billing", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "billing",
      description: "webhooks of the cloud hosts",
      app: { id: "local.billing", version: "0.1.0" },
      resources: [
        { kind: "database", name: "main" },
        { kind: "kv", name: "main" },
      ],
      grants: ["webhooks.receive"],
      webhooks: {
        "invoice-paid": {
          module: "billing",
          provider: "stripe",
          secret: "STRIPE_WEBHOOK_SECRET",
          events: ["invoice"],
        },
      },
    }),
  });
  await org("configureOrganization", { handle: "acme", root: trustRoot("acme") });
  await org("installApp", "local.billing", {});
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

async function org(method: string, ...args: unknown[]): Promise<unknown> {
  const reply = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await reply.json()) as { result: unknown }).result;
}

const send = async (event: object, { name = "invoice-paid", secret = SECRET } = {}) => {
  const body = JSON.stringify(event);
  const at = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${at}.${body}`).digest("hex");
  const answer = await worker.fetch("/", {
    method: "POST",
    body,
    headers: {
      "x-test-url": `https://billing-acme.forgeron.test/_sf/hooks/${name}`,
      "content-type": "application/json",
      "stripe-signature": `t=${at},v1=${signature}`,
    },
  });
  return [answer.status, await answer.text()];
};
/** Long for a busy machine, and shorter than the 10 s after which a run left behind is found. */
const SOON = { timeout: 8000 };
const invoice = (id: string, amount: number) => ({ id, type: "invoice.paid", data: { amount } });
const seen = async () =>
  (
    (await (
      await worker.fetch("/api/billing.seen?host=acme/local.billing", {
        method: "POST",
        body: "{}",
      })
    ).json()) as { result: unknown }
  ).result;

describe("webhooks, from the front door to the app, in workerd", () => {
  it("reach the app once each, when their signature is right", async () => {
    expect(await send(invoice("evt_0", 1))).toEqual([
      503,
      "The secret of this webhook is not set yet.",
    ]);
    await org("setSecret", "local.billing", "", "STRIPE_WEBHOOK_SECRET", SECRET, "per_x");

    expect((await send(invoice("evt_1", 2), { secret: "another" }))[0]).toBe(401);
    expect((await send(invoice("evt_1", 2), { name: "nothing" }))[0]).toBe(404);
    expect((await send(invoice("evt_1", 2), { name: "constructor" }))[0]).toBe(404);
    expect(await send({ id: "evt_2", type: "customer.created" })).toEqual([
      200,
      "Not an event this app listens to.",
    ]);

    expect(await send(invoice("evt_3", 3))).toEqual([200, "Received."]);
    await expect.poll(seen, SOON).toEqual([["evt_3", "invoice.paid", 3]]);
    // The service sends the same one again.
    expect(await send(invoice("evt_3", 3))).toEqual([200, "Received."]);
    expect(await send(invoice("evt_4", 4))).toEqual([200, "Received."]);
    await expect.poll(seen, SOON).toHaveLength(2);
    expect(await seen()).toEqual([
      ["evt_3", "invoice.paid", 3],
      ["evt_4", "invoice.paid", 4],
    ]);
  }, 30_000);

  it("are refused past 1 MiB", async () => {
    const [status] = await send({ ...invoice("evt_5", 5), text: "x".repeat(1_100_000) });
    expect(status).toBe(413);
  });
});
