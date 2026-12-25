/**
 * The computes of an app on Forgeron Cloud, in workerd: a workflow asks, the App Host takes the script
 * to its box (the real server of the box, run by the Python of this computer) and wakes the workflow.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { localBoxes } from "../test/builder.ts";
import { bundle, entryOf, root } from "../test/bundle.ts";
import { readEnd } from "./compute-box.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { action, app, compute, workflow, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const sales = app({
  id: "local.sales",
  name: "Sales",
  modules: ["sales"],
  permissions: {
    "jobs.background": { level: "sensitive", why: "Forecast." },
    "compute.run": { level: "sensitive", why: "Forecast." },
  },
});

const twice = compute({
  name: "sales.twice",
  tools: "python",
  script: "compute/twice.py",
  timeout: "10m",
  input: z.object({ n: z.number() }),
  output: z.object({ n: z.number() }),
  files: () => ({ "in.csv": "in.csv" }),
  outputs: ["out.csv"],
});

export const forecast = workflow(
  { name: "forecast", input: z.object({ n: z.number() }) },
  async ({ n }, { step }) => {
    let said;
    try {
      const { output, files } = await step.compute("twice", twice, { n }, { save: { "out.csv": "out.csv" } });
      said = JSON.stringify([output, files]);
    } catch (error) {
      said = error.message;
    }
    await step.run("keep", ({ kv }) => kv.put("said", said));
  },
);

export const ask = action(
  { name: "sales.ask", description: "Forecasts.", access: "write", input: z.object({ n: z.number() }) },
  async ({ n }, { files, kv, workflows }) => {
    await kv.delete("said");
    await files.put("in.csv", "a,b", { contentType: "text/csv" });
    return workflows.start(forecast, { n });
  },
);

export const stop = action(
  { name: "sales.stop", description: "Stops.", access: "write", input: z.object({ id: z.string() }) },
  ({ id }, { workflows }) => workflows.cancel(forecast, { id }),
);

export const said = action(
  { name: "sales.said", description: "Reads.", access: "read", input: z.object({}) },
  async (_, { files, kv }) => {
    const out = await files.get("out.csv");
    return { said: (await kv.get("said")) ?? null, out: out === null ? null : new TextDecoder().decode(out) };
  },
);
`;

const SCRIPT = `
import json, time
n = json.load(open("input.json"))["n"]
if n < 0: raise ValueError("n is negative")
if n > 100: time.sleep(n - 100)
open("out.csv", "w").write(open("in.csv").read() + "!")
json.dump({"n": n * 2}, open("output.json", "w"))
`;

const declaredComputes = {
  "sales.twice": {
    tools: "python",
    script: "worker/compute/twice.py",
    size: "small",
    timeoutSeconds: 600,
    outputs: ["out.csv"],
  },
};

let worker: Workerd;
let boxes: Awaited<ReturnType<typeof localBoxes>>;

beforeAll(async () => {
  boxes = await localBoxes();
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
      SF_COMPUTE_SMALL: "ComputeObject",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }),
      SF_TEST_SCRIPTS: JSON.stringify({ "worker/compute/twice.py": SCRIPT }),
    },
    loaders: ["LOADER"],
    servers: { SF_TEST_BOX: boxes.address },
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
  boxes?.dispose();
});

async function open(host: string, quotas = {}) {
  const opened = await worker.fetch(`/__test/open?host=${host}`, {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "sales",
      description: "computes",
      app: { id: "local.sales", version: "0.1.0" },
      resources: [
        { kind: "database", name: "main" },
        { kind: "kv", name: "main", data_domain: "sales" },
        { kind: "blob", name: "main", data_domain: "sales" },
        { kind: "job", name: "forecast" },
      ],
      agreements: ["sales"],
      grants: ["jobs.background", "compute.run"],
      people: { per_01JF0000000000000000000ADA: { email: "ada@moreau.fr", teams: [] } },
      computes: ["sales.twice"],
      quotas,
      declaredComputes,
      files: { maxBytes: 1_000_000, types: ["text/*"] },
    }),
  });
  if (opened.status !== 200) throw new Error(`open: ${opened.status} ${await opened.text()}`);
}

const call = async (host: string, name: string, input: unknown) => {
  const answer = await worker.fetch(`/api/${name}?host=${host}`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  const reply = (await answer.json()) as { ok: boolean; result: unknown };
  expect(reply).toMatchObject({ ok: true });
  return reply.result;
};
const said = async (host: string) =>
  (await call(host, "sales.said", {})) as { said: string | null; out: string | null };

describe("a compute on Forgeron Cloud", () => {
  it("gives the script its files, keeps what it leaves and wakes the workflow", async () => {
    await open("acme/twice");
    await call("acme/twice", "sales.ask", { n: 21 });
    await expect
      .poll(async () => (await said("acme/twice")).said, { timeout: 8_000 })
      .not.toBeNull();
    expect(await said("acme/twice")).toEqual({
      said: '[{"n":42},{"out.csv":{"key":"out.csv","size":4}}]',
      out: "a,b!",
    });
    await expect.poll(() => boxes.up()).toBe(0);
  }, 30_000);

  it("fails its step when the script fails, and keeps nothing", async () => {
    await open("acme/fails");
    await call("acme/fails", "sales.ask", { n: -1 });
    await expect
      .poll(async () => (await said("acme/fails")).said, { timeout: 8_000 })
      .not.toBeNull();
    const { said: why, out } = await said("acme/fails");
    expect(why).toContain("ValueError: n is negative");
    expect(out).toBeNull();
    await expect.poll(() => boxes.up()).toBe(0);
  }, 30_000);

  it("stops the script once its run is cancelled", async () => {
    await open("acme/stops");
    const { id } = (await call("acme/stops", "sales.ask", { n: 120 })) as { id: string };
    await expect.poll(() => boxes.up(), { timeout: 10_000 }).toBe(1);
    await call("acme/stops", "sales.stop", { id });
    await expect.poll(() => boxes.up(), { timeout: 10_000 }).toBe(0);
  }, 30_000);

  it("goes on with the same box when its host stops", async () => {
    await open("acme/host");
    await call("acme/host", "sales.ask", { n: 103 });
    await expect.poll(() => boxes.up(), { timeout: 10_000 }).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await worker.fetch("/__test/stop?host=acme/host");
    // The database asks again 10 seconds later: the script is over, and its box still has all of it.
    await expect
      .poll(async () => (await said("acme/host")).said, { timeout: 25_000 })
      .toContain("206");
    await expect.poll(() => boxes.up()).toBe(0);
  }, 40_000);

  it("stops the script when it has used all the app may use in a day", async () => {
    await open("acme/capped", { compute_seconds: 3 });
    await call("acme/capped", "sales.ask", { n: 160 });
    await expect
      .poll(async () => (await said("acme/capped")).said, { timeout: 15_000 })
      .toContain("it took more than its 3 seconds");
    await expect.poll(() => boxes.up()).toBe(0);
  }, 30_000);

  it("waits for the next day when the app used its quota", async () => {
    await open("acme/quota", { compute_seconds: 0 });
    await call("acme/quota", "sales.ask", { n: 1 });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(boxes.up()).toBe(0);
    expect((await said("acme/quota")).said).toBeNull();
  }, 30_000);
});

describe("what a box says", () => {
  it("is not taken for granted", () => {
    expect(readEnd({ state: "running" })).toBeNull();
    expect(readEnd({ state: "done", files: { a: 1, b: -2, c: "x" } })).toEqual({
      state: "done",
      files: { a: 1, b: 0, c: 0 },
    });
    expect(readEnd({ state: "failed", reason: "?", error: 3 })).toEqual({
      state: "failed",
      reason: "script",
      error: "",
      log: "",
    });
    expect(readEnd("nonsense")).toMatchObject({ state: "broken" });
  });
});
