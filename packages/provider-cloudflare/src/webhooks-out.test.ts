/**
 * The webhooks an app sends, on the cloud's hosts in workerd: an event of the app, once saved,
 * goes to the addresses its Organization gave, signed, and again until it is received.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { receiveWebhook } from "@stackforge/host-core";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";
import type { WebhookView } from "./webhooks-out.ts";

const APP = `
import { action, app, event, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const crm = app({ id: "local.crm", name: "CRM", modules: ["crm"] });
export const won = event({
  name: "deal.won",
  description: "A deal is won.",
  payload: z.object({ deal: z.string() }),
  webhook: true,
});
export const win = action(
  { name: "crm.win", description: "Win.", access: "write", input: z.object({ deal: z.string() }), emits: ["deal.won"] },
  async ({ deal }, { events }) => {
    events.emit("deal.won", { deal });
    if (deal === "undone") throw new Error("no");
  },
);
`;

let worker: Workerd;
const post = async (path: string, body: object): Promise<any> => {
  const answer = await worker.fetch(path, { method: "POST", body: JSON.stringify(body) });
  return ((await answer.json()) as { result: unknown }).result;
};
const org = (method: string, ...args: unknown[]) => post("/__test/org?org=acme", { method, args });
const change = (body: object) => org("changeWebhook", body, "acct_owner");
const list = (): Promise<WebhookView[]> => org("webhooksOut");
/** What left since the last time; `answers` is what the next ones get. */
const received = (
  answers?: number,
): Promise<[string, { name: string; value: string }[], string][]> =>
  post("/__test/app-host?host=acme/local.crm", {
    method: "received",
    args: answers === undefined ? [] : [answers],
  });
const win = (deal: string) => post("/api/crm.win?host=acme/local.crm", { deal });

const URL_A = "https://hooks.example.com/a";
const SOON = { timeout: 8000 };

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
  await worker.fetch("/__test/open?host=acme/local.crm", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "crm",
      description: "an app that sends webhooks",
      app: { id: "local.crm", version: "0.1.0" },
      resources: [{ kind: "database", name: "main" }],
      leaving: ["deal.won"],
    }),
  });
  await org("configureOrganization", { handle: "acme", root: trustRoot("acme") });
  await org("installApp", "local.crm", {});
  await org("leavingForTest", "local.crm", ["deal.won"]);
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

beforeEach(async () => {
  for (const { id } of await list()) await change({ do: "remove", id });
  await received(200);
});

const add = async (url = URL_A) =>
  (await change({ do: "add", app: "crm", url, events: ["deal.won"] })).made as {
    id: string;
    secret: string;
  };

/** Whether another Stackforge app, with `on.webhook({ provider: "standard" })`, takes it. */
const verified = async (
  secret: string,
  [, headers, body]: Awaited<ReturnType<typeof received>>[number],
) => {
  const delivery = {
    method: "POST",
    query: "",
    headers: Object.fromEntries(headers.map((h) => [h.name, h.value])),
    body: new TextEncoder().encode(body),
  };
  const webhook = { module: "crm", provider: "standard", secret: "S" } as const;
  return (await receiveWebhook(webhook, secret, delivery, Date.now())).status === 200;
};

it("sends a marked event to who listens, signed, once its writes are saved", async () => {
  const { id, secret } = await add();
  expect(secret).toMatch(/^whsec_/);
  await win("undone");
  await win("d1");
  let sent: Awaited<ReturnType<typeof received>> = [];
  await expect.poll(async () => (sent = [...sent, ...(await received())]), SOON).toHaveLength(1);
  const [url, , body] = sent[0]!;
  expect(url).toBe(URL_A);
  expect(JSON.parse(body)).toMatchObject({ type: "deal.won", data: { deal: "d1" } });
  expect(await verified(secret, sent[0]!)).toBe(true);
  await expect.poll(async () => (await list())[0]?.last?.status, SOON).toBe(200);
  expect(await list()).toMatchObject([{ id, app: "crm", url: URL_A, stopped: null }]);
  // The secret is told once.
  expect(JSON.stringify(await list())).not.toContain(secret.slice(6));
}, 30_000);

it("signs with the old secret too for a day after a new one", async () => {
  const { id, secret } = await add();
  const renewed = (await change({ do: "new-secret", id })).made as { secret: string };
  expect(renewed.secret).not.toBe(secret);
  await win("d2");
  let sent: Awaited<ReturnType<typeof received>> = [];
  await expect.poll(async () => (sent = [...sent, ...(await received())]), SOON).toHaveLength(1);
  expect(await verified(secret, sent[0]!)).toBe(true);
  expect(await verified(renewed.secret, sent[0]!)).toBe(true);
}, 30_000);

it("stops an address that says it is gone, until an owner starts it again", async () => {
  const { id } = await add();
  await received(410);
  await win("d3");
  await expect.poll(async () => (await list())[0]?.stopped, SOON).toBe("gone");
  await received(200);
  expect(await org("webhooksFor", "local.crm", "deal.won")).toEqual([]);
  await change({ do: "start", id });
  expect(await org("webhooksFor", "local.crm", "deal.won")).toEqual([id]);
  await change({ do: "stop", id });
  expect(await org("webhooksFor", "local.crm", "deal.won")).toEqual([]);
}, 30_000);

it("tries again an address that failed, without holding the others", async () => {
  await add();
  await add("https://hooks.example.com/b");
  await received(500);
  await win("d4");
  let sent: Awaited<ReturnType<typeof received>> = [];
  await expect.poll(async () => (sent = [...sent, ...(await received())]), SOON).toHaveLength(2);
  await received(200);
  expect(new Set(sent.map(([url]) => url)).size).toBe(2);
  const again: typeof sent = [];
  await expect
    .poll(async () => (again.push(...(await received())), again.length), { timeout: 40_000 })
    .toBe(2);
  // The same message: who received it twice knows.
  const ids = [...sent, ...again].map(([, h]) => h.find((x) => x.name === "webhook-id")?.value);
  expect(new Set(ids).size).toBe(1);
}, 60_000);

it("refuses what would never work, and says why", async () => {
  const given = { do: "add", app: "crm", url: URL_A, events: ["deal.won"] };
  const refused = async (more: object) =>
    ((await change({ ...given, ...more })) as { refused: string }).refused;
  expect(await refused({ app: "other" })).toBe("There is no app other.");
  expect(await refused({ events: ["deal.lost"] })).toBe(
    "crm does not send the event deal.lost: it sends deal.won.",
  );
  for (const url of ["http://hooks.example.com", "https://10.0.0.8", "https://printer.local"])
    expect(await refused({ url })).toBe("A webhook goes to an https address with a public name.");
  expect(await refused({ url: "https://me:pw@hooks.example.com" })).toContain("without a password");
  expect(await refused({ do: "remove", id: "whk_none", app: undefined, url: undefined })).toBe(
    "There is no webhook whk_none.",
  );
  expect(await list()).toEqual([]);
});

it("keeps the addresses of a removed app until it is erased", async () => {
  const { id } = await add();
  const remove = (days: number) =>
    org("removeApp", "local.crm", { days, force: true }, "lea@moreau.fr");
  await remove(30);
  await org("putBackApp", "local.crm", "lea@moreau.fr");
  expect(await list()).toMatchObject([{ id }]);
  await remove(0);
  expect(await list()).toEqual([]);
}, 30_000);
