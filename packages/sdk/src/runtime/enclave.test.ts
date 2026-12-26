import { expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import { action, app, type Context, type DataRequest, sealed, table } from "../index.ts";
import { testApp } from "../testing.ts";

const employees = table("employees", {
  row: z.object({
    id: z.string(),
    name: z.string(),
    iban: sealed(z.string().min(8), { show: "last4" }).nullable(),
    salary: sealed(z.object({ amount: z.number(), since: z.date() })).nullable(),
  }),
});
const of = (data: DataRequest[], permissions = {}) =>
  app({ id: "test.hr", name: "HR", description: "HR.", permissions, data } as never);
const pay: DataRequest = {
  domain: "test.pay",
  mode: "write",
  fields: ["employees.iban", "employees.salary"],
  why: "Pays the salaries.",
};
let work: (ctx: Context) => Promise<unknown>;
const doWork = action(
  {
    name: "hr.work",
    description: "Runs the work of a test.",
    access: "write",
    input: z.object({}),
    output: z.any(),
  },
  async (_input, ctx) => (await work(ctx)) ?? null,
);
const open = (data: DataRequest[], permissions = {}, more = {}) => {
  const t = testApp({ app: of(data, permissions), definitions: [employees, doWork], ...more });
  const run = (body: typeof work) => {
    work = body;
    return t.run(doWork, {});
  };
  return { t, run };
};
const iban = "FR76 3000 6000 0112 3456 4521";

it("closes a value, shows its end, and opens it for a person who says why", async () => {
  const { t, run } = open([pay]);
  const since = new Date("2026-06-01T00:00:00Z");
  await run(async (ctx) => {
    const closed = await ctx.enclave.seal(employees, { iban, salary: { amount: 3200, since } });
    expectTypeOf(closed.iban.masked).toBeString();
    await ctx["employees"].insert({ id: "ada", name: "Ada", ...closed });
    await ctx["employees"].insert({ id: "bob", name: "Bob", iban: null, salary: null });
  });
  const [row] = await t.rows(employees as never);
  expect(row).toMatchObject({ iban: { masked: "•••• 4521" }, salary: { masked: "••••" } });
  expect(JSON.stringify(row)).not.toMatch(/3000|3200/);

  await run(async (ctx) => {
    const why = "Pays June";
    const opened = await ctx.enclave.open(employees, "ada", ["iban", "salary"], { why });
    expectTypeOf(opened.salary!.amount).toBeNumber();
    expect(opened).toEqual({ iban, salary: { amount: 3200, since } });
    expect(await ctx.enclave.open(employees, "bob", ["iban"], { why })).toEqual({ iban: null });
    await expect(ctx.enclave.open(employees, "eve", ["iban"], { why })).rejects.toThrow("No row");
  });
  await expect(run(async (ctx) => ctx.enclave.seal(employees, { iban: "secret" }))).rejects.toThrow(
    expect.objectContaining({ message: expect.not.stringContaining("secret") }),
  );
});

it("stays closed without the agreement, and for a row not saved yet", async () => {
  const closed = open([pay], {}, { agreements: [] });
  await expect(closed.run(async (ctx) => ctx.enclave.seal(employees, { iban }))).rejects.toThrow(
    expect.objectContaining({ code: "FORBIDDEN" }),
  );
  const { run } = open([pay]);
  await expect(
    run(async (ctx) => {
      const given = await ctx.enclave.seal(employees, { iban });
      await ctx["employees"].insert({ id: "ada", name: "Ada", salary: null, ...given });
      return ctx.enclave.open(employees, "ada", ["iban"], { why: "Now" });
    }),
  ).rejects.toThrow("not saved yet");
});

it("holds app.ts and the tables to the same fields", () => {
  const start = (data: DataRequest[]) => () => open(data);
  expect(start([])).toThrow("`employees.iban` is sealed: name it in `data` of app.ts");
  expect(start([{ ...pay, fields: [...pay.fields, "employees.name"] }])).toThrow(
    "names `employees.name`, which is no field declared with `sealed()`",
  );
});
