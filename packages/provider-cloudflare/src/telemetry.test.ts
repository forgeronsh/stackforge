import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ErrorGroup, MetricsView, RunDetail, RunPage } from "@stackforge/contracts/host-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

/** An app that logs in every way there is, in requests that overlap, in a cron and in a queue. */
const APP = `
import { action, app, event, on, trigger, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const shop = app({
  id: "local.shop",
  name: "Shop",
  modules: ["orders"],
  secrets: { PAY_KEY: { why: "Pays." } },
  permissions: { "jobs.background": { level: "sensitive", why: "Tidies up." } },
});

export const create = action(
  { name: "orders.create", description: "Creates an order.", access: "write", input: z.object({ title: z.string() }) },
  async ({ title }, { logger, telemetry, secrets, kv }) => {
    if (title === "crash") throw new TypeError("no price for 42");
    const key = await secrets.get("PAY_KEY");
    logger.info("Paying", { title, key, password: "x" });
    await telemetry.trace("price", () => kv.put(title, "1"));
    telemetry.count("orders.created");
    console.warn("paid", title, "with", key);
  },
);

export const tidied = event({ name: "order.tidied", payload: z.object({ n: z.number() }) });
export const tidy = action(
  { name: "orders.tidy", description: "Tidies.", access: "write", emits: ["order.tidied"], input: z.object({}) },
  (_input, { events }) => events.emit("order.tidied", { n: 1 }),
);
export const onTidied = trigger({ name: "count", on: on.event("order.tidied", { mode: "queue" }) }, async ({ n }, { logger }) => {
  logger.debug("Counting", { n });
  throw new Error("cannot count");
});
export const nightly = trigger({ name: "nightly", on: on.cron("0 8 * * *", { timezone: "Europe/Paris" }) }, async (_run, { logger }) => {
  logger.info("Good night");
});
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
/** The log is sent once the answer left: read again until it is there. */
const until = async (enough: (page: RunPage) => boolean): Promise<RunPage> => {
  for (let i = 0; ; i += 1) {
    const page = await host<RunPage>("logs", { limit: 50 });
    if (enough(page) || i > 100) return page;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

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
  await open("2027-01-10T06:00:00Z");
}, 60_000);

const open = (now: string) =>
  worker.fetch("/__test/open", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "shop",
      description: "an app that logs",
      now,
      app: { id: "local.shop", version: "0.1.0" },
      resources: [
        { kind: "database", name: "main" },
        { kind: "kv", name: "main" },
        { kind: "queue", name: "main" },
        { kind: "secret", name: "PAY_KEY" },
      ],
      // A directory of its own: this host has no Organization whose Vault to read.
      people: { per_01JF0000000000000000000ADA: { email: "ada@test.test" } },
      secrets: { PAY_KEY: "not-a-real-value" },
      crons: [{ name: "nightly", cron: "0 8 * * *", timezone: "Europe/Paris" }],
    }),
  });

afterAll(async () => {
  await worker?.dispose();
});

describe("the runs of an app on Forgeron Cloud's hosts, in workerd", () => {
  it("keeps each request with its lines, calls and spans, and hides the secrets", async () => {
    const titles = ["Roof", "Door", "Wall"];
    const answers = await Promise.all(titles.map((title) => run("orders.create", { title })));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    const { runs } = await until((p) => p.runs.filter((r) => r.lines.length === 2).length === 3);
    expect(runs).toHaveLength(3);
    for (const one of runs) {
      const title = String(one.lines[0]?.fields?.["title"]);
      expect(one).toMatchObject({
        kind: "api",
        name: "orders.create",
        path: "/api/orders.create",
        person: "per_01JF0000000000000000000ADA",
        version: "0.1.0",
        status: 200,
        ok: true,
        lines: [
          { level: "info", message: "Paying", fields: { key: "[secret]", password: "[hidden]" } },
          { level: "warn", message: `paid ${title} with [secret]` },
        ],
      });
      const detail = (await host<RunDetail | null>("logOf", one.id))!;
      expect(detail.calls.map((c) => [c.op, c.target, c.error])).toEqual([
        ["secret.get", "PAY_KEY", null],
        ["kv.put", "main", null],
      ]);
      expect(detail.spans).toMatchObject([{ name: "price", ok: true }]);
    }
    expect(runs.map((r) => r.lines[0]?.fields?.["title"]).sort()).toEqual([...titles].sort());
  });

  it("groups an error with the same ones, and counts what runs", async () => {
    await Promise.all([1, 2].map(() => run("orders.create", { title: "crash" })));
    await until((p) => p.runs.filter((r) => r.error !== null).length === 2);
    const errors = await host<ErrorGroup[]>("errors");
    expect(errors).toMatchObject([
      { type: "TypeError", message: "no price for 42", name: "orders.create", count: 2 },
    ]);
    expect(errors[0]?.stack).toContain("at ");
    const metrics = await host<MetricsView>("metrics", { step: "minute" });
    expect(metrics.names).toMatchObject([
      { kind: "api", name: "orders.create", runs: 5, errors: 2 },
    ]);
    expect(metrics.counts).toEqual({ "orders.created": 3 });
    expect(metrics.calls).toMatchObject([
      { op: "kv.put", count: 3 },
      { op: "secret.get", count: 3 },
    ]);
  });

  it("keeps a cron and each message of a queue as a run of its own, after a new version too", async () => {
    expect((await run("orders.tidy", {})).status).toBe(200);
    await open("2027-01-10T08:00:00Z");
    await worker.fetch("/__test/wake");
    const { runs } = await until(
      (p) =>
        p.runs.some((r) => r.kind === "cron" && r.lines.length > 0) &&
        p.runs.some((r) => r.kind === "queue" && r.error !== null),
    );
    expect(runs.find((r) => r.kind === "cron")).toMatchObject({
      name: "nightly",
      ok: true,
      lines: [{ message: "Good night" }],
    });
    expect(runs.find((r) => r.kind === "queue")).toMatchObject({
      name: "count",
      ok: false,
      lines: [{ message: "Counting" }],
      error: { type: "Error", message: "cannot count" },
    });
    // What the app logged before is still there.
    expect(runs.filter((r) => r.name === "orders.create")).toHaveLength(5);
  });
});
