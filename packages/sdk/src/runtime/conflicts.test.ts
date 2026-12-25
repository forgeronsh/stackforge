import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, event, on, table, tableSql, trigger } from "../index.ts";
import { testApp, type TestApp } from "../testing.ts";

const Counter = z.object({
  id: z.string(),
  team: z.string(),
  name: z.string(),
  total: z.int(),
  closedAt: z.date().nullable(),
});
const counters = table("counters", {
  description: "Counters.",
  row: Counter,
  indexes: [["team"]],
  unique: [["team", "name"]],
});

const shop = app({
  id: "test.shop",
  name: "Shop",
  description: "Two callers at once.",
  permissions: {
    "jobs.background": { why: "Counts at night." },
    "network.fetch": { why: "Pays.", targets: ["pay.example"] },
  },
} as never);

const added = event({ name: "counter.added", payload: z.object({ id: z.string() }) });

const add = action(
  {
    name: "counters.add",
    description: "Adds one.",
    access: "write",
    input: z.object({ id: z.string() }),
    output: Counter,
    emits: ["counter.added"],
  },
  async ({ id }, { counters: rows, events, audit }) => {
    const row = await rows.get(id);
    events.emit("counter.added", { id });
    audit.record("added", { from: row.total });
    return rows.update({ ...row, total: row.total + 1 });
  },
);

const open = action(
  {
    name: "counters.open",
    description: "Opens the next counter of a team, numbered after the others.",
    access: "write",
    input: z.object({ team: z.string() }),
    output: Counter,
  },
  async ({ team }, { counters: rows, ids }) => {
    const n = (await rows.count({ team })) + 1;
    return rows.insert({ id: ids.next("c"), team, name: `n${n}`, total: 0, closedAt: null });
  },
);

const pay = action(
  {
    name: "counters.pay",
    description: "Pays, then counts.",
    access: "write",
    input: z.object({ id: z.string(), method: z.string() }),
    output: Counter,
  },
  async ({ id, method }, { counters: rows, http }) => {
    const row = await rows.get(id);
    await http.fetch("https://pay.example/", { method });
    return rows.update({ ...row, total: row.total + 1 });
  },
);

const night = trigger(
  { name: "night", on: on.cron("0 0 * * *", { timezone: "UTC" }) },
  async ({ step }, { counters: rows, events }) => {
    const all: { id: string }[] = await step("all", () => rows.list({ orderBy: { id: "asc" } }));
    for (const { id } of all) {
      await step(`add-${id}`, async () => {
        const row = await rows.get(id);
        events.emit("counter.added", { id });
        await rows.update({ ...row, total: row.total + 1 });
      });
    }
  },
);

const mount = (fetch?: (url: string, init: RequestInit) => Promise<Response>): TestApp =>
  testApp({
    app: shop,
    definitions: [counters, added, add, open, pay, night],
    ...(fetch === undefined ? {} : { fetch }),
  });
const totals = async (mounted: ReturnType<typeof mount>) =>
  (await mounted.rows(counters)).map((r) => r["total"]);

describe("two actions on the same row", () => {
  it("both count: the second runs again on what the first wrote", async () => {
    const mounted = mount();
    await mounted.seed(counters, { id: "a", total: 0 });
    const results = await Promise.all([
      mounted.run(add, { id: "a" }),
      mounted.run(add, { id: "a" }),
    ]);
    expect(await totals(mounted)).toEqual([2]);
    expect(results.map((r) => r.total).sort()).toEqual([1, 2]);
  });

  it("tell their events and records once each, not once per run", async () => {
    const mounted = mount();
    await mounted.seed(counters, { id: "a", total: 0 });
    await Promise.all([mounted.run(add, { id: "a" }), mounted.run(add, { id: "a" })]);
    expect(mounted.events.emitted("counter.added")).toHaveLength(2);
    expect(mounted.records.map((r) => r.details["from"])).toEqual([0, 1]);
  });

  it("holds with a hundred at once", async () => {
    const mounted = mount();
    await mounted.seed(counters, { id: "a", total: 0 });
    await Promise.all(Array.from({ length: 100 }, () => mounted.run(add, { id: "a" })));
    expect(await totals(mounted)).toEqual([100]);
  });

  it("sees a row that appeared in what was counted", async () => {
    const mounted = mount();
    await Promise.all(Array.from({ length: 5 }, () => mounted.run(open, { team: "ops" })));
    expect((await mounted.rows(counters)).map((r) => r["name"]).sort()).toEqual([
      "n1",
      "n2",
      "n3",
      "n4",
      "n5",
    ]);
  });

  it("leaves actions on other rows alone", async () => {
    const mounted = mount();
    await mounted.seed(counters, { id: "a", name: "a", total: 0 });
    await mounted.seed(counters, { id: "b", name: "b", total: 0 });
    await Promise.all([mounted.run(add, { id: "a" }), mounted.run(add, { id: "b" })]);
    expect(await totals(mounted)).toEqual([1, 1]);
    expect(mounted.logs.filter((l) => l.message.includes("runs again"))).toEqual([]);
  });
});

it("a write does not hide that what was read before it changed", async () => {
  const free = action(
    {
      name: "counters.free",
      description: "Whether a counter was still at zero, asked before and after writing it.",
      access: "write",
      input: z.object({}),
      output: z.array(z.int()),
    },
    async (_input, { counters: rows, http }) => {
      const zero = () => rows.count({ id: "a", total: 0 });
      const before = await zero();
      await http.fetch("https://pay.example/", { method: "GET" });
      await rows.update({ id: "a", team: "ops", name: "a", total: 0, closedAt: null });
      return [before, await zero()];
    },
  );
  let calls = 0;
  const mounted: TestApp = testApp({
    app: shop,
    definitions: [counters, added, add, free],
    fetch: async () => {
      calls += 1;
      if (calls === 1) await mounted.run(add, { id: "a" });
      return new Response("ok");
    },
  });
  await mounted.seed(counters, { id: "a", team: "ops", name: "a", total: 0 });
  expect(await mounted.run(free, {})).toEqual([0, 1]);
});

describe("an action that already acted outside the database", () => {
  /** Another caller writes while the action waits for the payment. */
  const paying = async (method: string) => {
    let calls = 0;
    const mounted = mount(async () => {
      calls += 1;
      if (calls === 1) await mounted.run(add, { id: "a" });
      return new Response("ok");
    });
    await mounted.seed(counters, { id: "a", total: 0 });
    const outcome = await mounted.run(pay, { id: "a", method }).then(
      () => "saved",
      (error: { code: string }) => error.code,
    );
    return { outcome, calls, totals: await totals(mounted) };
  };

  it("is refused with CONFLICT rather than pay twice, and the other write stays", async () => {
    expect(await paying("POST")).toEqual({ outcome: "CONFLICT", calls: 1, totals: [1] });
  });

  it("runs again when it only read", async () => {
    expect(await paying("GET")).toEqual({ outcome: "saved", calls: 2, totals: [2] });
  });
});

it("a job runs again from the step in conflict, and keeps the events of the others", async () => {
  const mounted = mount();
  await mounted.seed(counters, { id: "a", name: "a", total: 0 });
  await mounted.seed(counters, { id: "b", name: "b", total: 0 });
  await Promise.all([
    mounted.runJob(night),
    mounted.run(add, { id: "a" }),
    mounted.run(add, { id: "b" }),
  ]);
  expect(await totals(mounted)).toEqual([2, 2]);
  expect(mounted.events.emitted("counter.added")).toHaveLength(4);
});

it("a job that saved something outside its steps does not save it twice", async () => {
  const late = trigger(
    { name: "late", on: on.cron("0 0 * * *", { timezone: "UTC" }) },
    async ({ step }, { counters: rows, ids }) => {
      await rows.insert({ id: ids.next("c"), team: "x", name: "", total: 9, closedAt: null });
      await step("nothing", () => null);
      const row = await rows.get("a");
      await mounted.run(add, { id: "a" });
      await rows.update({ ...row, total: 5 });
    },
  );
  const mounted: TestApp = testApp({ app: shop, definitions: [counters, added, add, late] });
  await mounted.seed(counters, { id: "a", team: "ops", total: 0 });
  await expect(mounted.runJob(late)).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await totals(mounted)).sort()).toEqual([1, 9]);
});

describe("unique", () => {
  it("is a unique index of the migration", () => {
    expect(tableSql(counters).slice(1)).toEqual([
      'CREATE INDEX "counters_team" ON "counters" ("team")',
      'CREATE UNIQUE INDEX "counters_team_name_unique" ON "counters" ("team", "name")',
    ]);
  });

  it("refuses the second row and names the fields", async () => {
    const mounted = mount();
    await mounted.seed(counters, { team: "ops", name: "x" });
    await expect(mounted.seed(counters, { team: "ops", name: "x" })).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Another row of `counters` already has this `team` and `name`.",
      details: { data: { table: "counters", fields: ["team", "name"] } },
    });
    await mounted.seed(counters, { team: "sales", name: "x" });
    expect(await mounted.rows(counters)).toHaveLength(2);
  });
});

it("a null in a filter finds the rows without a value", async () => {
  const listed = action(
    {
      name: "counters.open-ones",
      description: "The open ones.",
      access: "write",
      input: z.object({}),
      output: z.array(z.string()),
    },
    async (_input, { counters: rows }) => {
      expect(await rows.count({ closedAt: null, team: "ops" })).toBe(1);
      return (await rows.list({ where: { closedAt: null } })).map((r: { id: string }) => r.id);
    },
  );
  const mounted = testApp({ app: shop, definitions: [counters, listed] });
  await mounted.seed(counters, { id: "a", team: "ops", name: "a", closedAt: null });
  await mounted.seed(counters, { id: "b", team: "ops", name: "b", closedAt: new Date() });
  expect(await mounted.run(listed, {})).toEqual(["a"]);
});
