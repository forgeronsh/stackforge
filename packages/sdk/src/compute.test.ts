// compute(): heavy work a workflow asks for, which a test answers in the place of the script.
import { describe, expect, it } from "vitest";

import { action, app, compute, workflow, z } from "./index.ts";
import { testApp, type TestAppOptions } from "./testing.ts";

const sales = app({
  id: "moreau.sales",
  name: "Sales",
  modules: ["sales"],
  resources: { blob: { maxSize: "1MB", types: ["text/csv", "text/plain"] } },
  permissions: { "jobs.background": { level: "sensitive" }, "compute.run": { level: "sensitive" } },
});

const forecast = compute({
  name: "sales.forecast",
  tools: "python",
  script: "compute/forecast.py",
  size: "medium",
  timeout: "30m",
  input: z.object({ month: z.string(), from: z.date() }),
  output: z.object({ total: z.number(), at: z.date() }),
  files: ({ month }) => ({ "sales.csv": `sales/${month}.csv` }),
  outputs: ["next.csv", "log.txt"],
});

const monthly = workflow(
  {
    name: "monthly",
    input: z.object({ month: z.string() }),
    output: z.object({ total: z.number(), year: z.number(), key: z.string(), size: z.number() }),
  },
  async ({ month }, { step }) => {
    const { output, files } = await step.compute(
      "forecast",
      forecast,
      { month, from: new Date("2026-12-01T00:00:00Z") },
      { save: { "next.csv": `forecasts/${month}.csv` } },
    );
    const { key = "", size = 0 } = files["next.csv"] ?? {};
    return { total: output.total, year: output.at.getUTCFullYear(), key, size };
  },
);

const begin = action(
  {
    name: "sales.begin",
    description: "Starts the forecast of a month",
    access: "write",
    input: z.object({ sales: z.string().optional() }),
    output: z.object({ id: z.string() }),
  },
  async ({ sales: rows }, { files, workflows }) => {
    if (rows !== undefined) await files.put("sales/2026-12.csv", rows, { contentType: "text/csv" });
    return { id: (await workflows.start(monthly, { month: "2026-12" })).id };
  },
);
const look = action(
  {
    name: "sales.look",
    description: "Where the forecast is",
    access: "write",
    input: z.object({ id: z.string() }),
    output: z.object({ state: z.string(), error: z.string(), output: z.any(), files: z.any() }),
  },
  async ({ id }, { files, workflows }) => {
    const run = await workflows.get(monthly, { id });
    const { files: found } = await files.browse();
    return {
      state: run?.state ?? "",
      error: run?.error ?? "",
      output: run?.output ?? null,
      files: found.map(({ key, contentType }) => `${key} ${contentType}`),
    };
  },
);

const start = (options: Partial<TestAppOptions>) =>
  testApp({ app: sales, definitions: [forecast, monthly, begin, look], ...options });
const text = new TextDecoder();

describe("compute()", () => {
  it("gives the workflow what the script leaves, and keeps the files it names", async () => {
    const seen: unknown[] = [];
    const t = start({
      compute: {
        "sales.forecast": (input, files) => {
          seen.push(input, text.decode(files["sales.csv"]));
          return {
            output: { total: 12, at: new Date("2027-01-01T00:00:00Z") },
            files: { "next.csv": "day,12", "log.txt": "lost" },
          };
        },
      },
    });
    const { id } = await t.run(begin, { sales: "day,1" });
    expect(seen).toEqual([{ month: "2026-12", from: "2026-12-01T00:00:00.000Z" }, "day,1"]);
    expect(await t.run(look, { id })).toMatchObject({
      state: "done",
      output: { total: 12, year: 2027, key: "forecasts/2026-12.csv", size: 6 },
      files: ["forecasts/2026-12.csv text/csv", "sales/2026-12.csv text/csv"],
    });
  });

  it("throws in the workflow when the script fails, and keeps no file", async () => {
    const t = start({
      compute: {
        "sales.forecast": () => {
          throw new Error("no sale in this month");
        },
      },
    });
    const { id } = await t.run(begin, { sales: "" });
    expect(await t.run(look, { id })).toMatchObject({
      state: "failed",
      error: "INTERNAL: The compute `sales.forecast` failed: no sale in this month",
      files: ["sales/2026-12.csv text/csv"],
    });
  });

  it.each([
    ["a file that is not there", {}, undefined, "The file `sales/2026-12.csv` does not exist."],
    ["a file the script did not leave", { files: { "next.csv": "" } }, "a", "it left no `log.txt`"],
    [
      "a file the app does not take",
      { files: { "next.csv": "a".repeat(2_000_000), "log.txt": "" } },
      "a",
      "This file is 2000000 bytes",
    ],
  ])("fails for %s", async (_, left, rows, why) => {
    const t = start({ compute: { "sales.forecast": () => left } });
    const { id } = await t.run(begin, rows === undefined ? {} : { sales: rows });
    const { state, error } = await t.run(look, { id });
    expect(state).toBe("failed");
    expect(error).toContain(why);
  });

  it("says that a test runs no script", async () => {
    const t = start({});
    const { id } = await t.run(begin, { sales: "a" });
    expect((await t.run(look, { id })).error).toContain("testApp({ compute })");
  });

  it("needs its permission", async () => {
    const t = start({ grants: { except: ["compute.run"] } });
    const { id } = await t.run(begin, { sales: "a" });
    expect(await t.run(look, { id })).toMatchObject({ state: "ready" });
    expect(JSON.stringify(t.logs)).toContain("compute.run");
  });
});
