import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

/** An app that keeps in its kv the invoices whose mail came back. */
const APP = `
import { action, app, on, query, trigger, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const billing = app({
  id: "local.billing",
  name: "Billing",
  modules: ["billing"],
  permissions: { "email.send": { level: "sensitive", why: "Send the invoices." } },
});

export const remind = action(
  {
    name: "billing.remind",
    description: "Mails an invoice.",
    access: "write",
    input: z.object({ tag: z.string() }),
  },
  async ({ tag }, { email }) =>
    email.send({ to: "gone@example.com", subject: "Invoice", text: "Here.", thread: "inv_1", tag }),
);

export const returned = trigger(
  { name: "invoice-returned", on: on.mailStatus({ tag: "invoice", status: "bounced" }) },
  async ({ data }, { kv }) => {
    const seen = JSON.parse((await kv.get("seen")) ?? "[]");
    await kv.put("seen", JSON.stringify([...seen, [data.thread, data.recipient, data.reason]]));
  },
);

export const seen = query(
  {
    name: "billing.seen",
    description: "What came back.",
    access: "read",
    input: z.object({}),
    output: z.any(),
  },
  async (_, { kv }) => JSON.parse((await kv.get("seen")) ?? "[]"),
);
`;

let worker: Workerd;

const post = async (path: string, body: unknown): Promise<unknown> =>
  (
    (await (
      await worker.fetch(`${path}?host=acme/local.billing`, {
        method: "POST",
        body: JSON.stringify(body),
      })
    ).json()) as { result?: unknown }
  ).result;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: { APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }) },
    loaders: ["LOADER"],
  });
  await post("/__test/open", {
    recording: "host-api/1",
    name: "billing",
    description: "the triggers of mails on the cloud hosts",
    app: { id: "local.billing", version: "0.1.0" },
    resources: [
      { kind: "database", name: "main" },
      { kind: "kv", name: "main" },
    ],
    grants: ["email.send"],
    mail: {
      "invoice-returned": {
        module: "billing",
        on: "status",
        status: ["bounced"],
        tag: "invoice",
      },
    },
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

it("a mail that comes back starts the trigger of its tag, once", async () => {
  const other = (await post("/api/billing.remind", { tag: "other" })) as { id: string };
  const { id } = (await post("/api/billing.remind", { tag: "invoice" })) as { id: string };
  const news = { status: "bounced", reason: "550 5.1.1 User unknown" };
  await post("/__test/mail-news", { id: other.id, ...news });
  await post("/__test/mail-news", { id, ...news });
  // The provider says it again.
  await post("/__test/mail-news", { id, ...news });
  await expect
    .poll(() => post("/api/billing.seen", {}))
    .toEqual([["inv_1", { email: "gone@example.com" }, "550 5.1.1 User unknown"]]);
});
