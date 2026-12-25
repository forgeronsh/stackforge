import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { QuotaName, QuotaView } from "@stackforge/contracts/host-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

/** An app whose queue counts what it handled. */
const APP = `
import { action, app, event, on, trigger, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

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
export const onTidied = trigger({ name: "count", on: on.event("order.tidied", { mode: "queue" }) }, ({ n }, { kv }) =>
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
const run = async (name: string, input: unknown) =>
  (await (
    await worker.fetch(`/api/${name}`, { method: "POST", body: JSON.stringify(input) })
  ).json()) as { ok: boolean; result?: unknown };
const used = async (name: QuotaName) =>
  (await host<QuotaView[]>("quotas")).find((q) => q.name === name);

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

const open = (quotas: Partial<Record<QuotaName, number>>) =>
  worker.fetch("/__test/open", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "shop",
      description: "an app with limits",
      now: "2027-01-10T06:00:00Z",
      app: { id: "local.shop", version: "0.1.0" },
      resources: [
        { kind: "kv", name: "main" },
        { kind: "database", name: "main" },
        { kind: "queue", name: "main" },
      ],
      people: { per_01JF0000000000000000000ADA: { email: "ada@test.test" } },
      quotas,
    }),
  });

afterAll(async () => {
  await worker?.dispose();
});

const PERSON = "per_01JF0000000000000000000";
const actor = (who: string) => ({
  kind: "user",
  person: PERSON + who,
  session: "ses_01JF0000000000000000000ADA",
  access: ["read"],
  assurance: { method: "passkey", at: 0 },
});

describe("the quotas of an app on Forgeron Cloud's hosts, in workerd", () => {
  it("refuses the requests of a person past the minute's, then everyone's, with the wait", async () => {
    await open({ requests: 5, requests_per_person: 2 });
    const ask = (person: string) =>
      host<string | object>("issueRequestTicket", actor(person), "req_1");
    expect(typeof (await ask("ADA"))).toBe("string");
    expect(typeof (await ask("ADA"))).toBe("string");
    expect(await ask("ADA")).toMatchObject({ refused: { kind: "rate_limited" } });
    // Another person still has theirs, until the app as a whole has none.
    for (const person of ["BBB", "BBB", "EEE"]) expect(typeof (await ask(person))).toBe("string");
    expect(await ask("EEE")).toMatchObject({ refused: { kind: "rate_limited" } });
    expect(await used("requests")).toMatchObject({ used: 5, limit: 5, ceiling: 5 });
    expect(await used("requests_per_person")).toMatchObject({ used: 2 });
  });

  it("leaves the members half of the requests, whatever the visitors ask", async () => {
    await open({ requests: 4 });
    const visit = (ip: string) =>
      host<object>("issueVisitorTicket", { visitor: ip }, "req_1", {
        id: "req_1",
        kind: "request",
        name: "x",
      });
    for (const ip of ["203.0.113.1", "203.0.113.2"])
      expect(await visit(ip)).toMatchObject({ who: { id: expect.stringMatching(/^v_/) } });
    expect(await visit("203.0.113.3")).toMatchObject({ refused: { kind: "rate_limited" } });
    for (const _ of [1, 2])
      expect(typeof (await host("issueRequestTicket", actor("ADA"), "req_2"))).toBe("string");
  });

  it("postpones the jobs past the day's, and loses none", async () => {
    await open({ jobs: 2 });
    for (const n of [1, 2, 3, 4])
      expect(await run("orders.tidy", { n })).toMatchObject({ ok: true });
    for (let i = 0; i < 3; i += 1) await worker.fetch("/__test/wake");
    expect(await run("orders.done", {})).toMatchObject({ ok: true, result: 2 });
    expect(await used("jobs")).toMatchObject({ used: 2, limit: 2 });
  });

  it("takes an admin's limit under the platform's, and gives it back", async () => {
    await open({ jobs: 2 });
    const set = (limit: number | null) => host<object>("setQuota", "jobs", limit);
    expect(await set(1)).toMatchObject({ ok: true, quota: { limit: 1, ceiling: 2 } });
    expect(await set(3)).toMatchObject({ ok: false });
    expect(await used("jobs")).toMatchObject({ limit: 1 });
    expect(await set(null)).toMatchObject({ ok: true, quota: { limit: 2 } });
  });
});
