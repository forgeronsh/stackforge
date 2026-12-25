/**
 * A paused app on its host, in workerd: nothing of it runs, nothing of it is lost, and back in
 * service it goes on without a burst of what it missed.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { action, app, event, handler, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const shop = app({
  id: "local.shop",
  name: "Shop",
  modules: ["orders"],
  permissions: { "jobs.background": { level: "sensitive", why: "Tidies up." } },
});
export const tidied = event({ name: "order.tidied", payload: z.object({ n: z.number() }) });
export const tidy = action(
  { name: "orders.tidy", description: "Tidies.", access: "write", emits: ["order.tidied"], input: z.object({ n: z.number() }) },
  ({ n }, { events }) => events.emit("order.tidied", { n }),
);
export const onTidied = handler({ name: "count", event: "order.tidied", mode: "queue" }, ({ n }, { kv }) =>
  kv.put("done:" + n, "1"),
);
export const done = action(
  { name: "orders.done", description: "Counts.", access: "read", input: z.object({}) },
  async (_input, { kv }) => (await kv.list("done:")).length,
);
`;

let worker: Workerd;

const host = async <T>(method: string, ...args: unknown[]): Promise<T> => {
  const response = await worker.fetch("/__test/app-host", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await response.json()) as { result: T }).result;
};
const run = (name: string, input: unknown) =>
  worker.fetch(`/api/${name}`, { method: "POST", body: JSON.stringify(input) });
/** The app at `now`: its host's clock is the test's. */
const open = (now: string) =>
  worker.fetch("/__test/open", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "shop",
      description: "an app that is paused",
      now,
      app: { id: "local.shop", version: "0.1.0" },
      resources: [
        { kind: "kv", name: "main" },
        { kind: "database", name: "main" },
        { kind: "queue", name: "main" },
      ],
      people: { per_01JF0000000000000000000ADA: { email: "ada@test.test" } },
      crons: [{ name: "morning", cron: "0 8 * * *", timezone: "Europe/Paris" }],
    }),
  });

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
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const wake = async () => (await worker.fetch("/__test/wake")).json();

describe("a paused app on Forgeron Cloud's hosts, in workerd", () => {
  it("runs nothing, loses nothing, and skips the crons it missed", async () => {
    await open("2027-01-10T06:00:00Z");
    expect((await run("orders.tidy", { n: 1 })).status).toBe(200);
    await host("pause", { since: "2026-12-20T00:00:00Z", message: "Shop is paused." }, "send");

    const refused = await run("orders.done", {});
    expect([refused.status, refused.headers.get("retry-after")]).toEqual([503, "3600"]);
    expect(await refused.json()).toMatchObject({ error: { message: "Shop is paused." } });
    expect(await host("webhook", "x", {})).toMatchObject({ status: 503 });
    expect(await host("call", { op: "host.hello" })).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });
    const lines = await host<string>("stream", { op: "ai.generate", args: {} });
    expect(lines.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(lines)).toMatchObject({
      type: "reply",
      reply: { ok: false, error: { kind: "unavailable", message: "Shop is paused." } },
    });
    // Three mornings pass, and a new configuration does not wake it.
    await open("2027-01-13T06:00:00Z");
    expect(await wake()).toEqual({ messages: 0, timers: 0, runs: 0 });
    expect(await host("pauseFacts")).toEqual({ paused: true, heldMails: 0 });

    await host("pause", null, "send");
    // The order waited for it; the crons missed did not.
    expect(await wake()).toMatchObject({ runs: 1 });
    expect(await (await run("orders.done", {})).json()).toMatchObject({ ok: true, result: 1 });
    expect(await wake()).toMatchObject({ runs: 0 });
    const audit = (await (await worker.fetch("/__test/audit")).json()) as { op: string }[];
    expect(audit.map((e) => e.op).filter((op) => /^(app\.|schedule\.skipped)/.test(op))).toEqual([
      "app.pause",
      "app.resume",
      "schedule.skipped",
    ]);
  });

  it("starts at the date it is given", async () => {
    await host("pause", { since: "2100-01-01T00:00:00Z", message: "Later." }, "send");
    expect((await run("orders.done", {})).status).toBe(200);
    await host("pause", null, "send");
  });
});
