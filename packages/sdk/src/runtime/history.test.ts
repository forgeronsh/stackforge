import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, one, query, table } from "../index.ts";
import { testApp } from "../testing.ts";

const crm = app({ id: "test.crm", name: "CRM", permissions: {} } as never);
const companies = table("companies", { row: z.object({ id: z.string(), name: z.string() }) });
const deals = table("deals", {
  row: z.object({
    id: z.string(),
    companyId: z.string(),
    stage: z.enum(["new", "won"]),
    amount: z.number(),
    hot: z.boolean(),
    tags: z.array(z.string()),
    closeAt: z.date().nullable(),
    draft: z.string().nullable(),
  }),
  relations: { company: one("companies", { by: "companyId", onDelete: "cascade" }) },
  trash: { days: 5 },
  history: { except: ["draft"], days: 30 },
});
const bodies: ((ctx: any) => any)[] = [];
const options = { description: "Runs.", input: z.object({ body: z.int() }) };
const write = action({ name: "deals.write", access: "write", ...options }, ({ body }, ctx) =>
  bodies[body]!(ctx),
);
const look = query({ name: "deals.look", access: "read", ...options }, ({ body }, ctx) =>
  bodies[body]!(ctx),
);

async function open() {
  const t = testApp({
    app: crm,
    definitions: [companies, deals, write, look],
  });
  const run = (definition: any) => (body: (ctx: any) => any) =>
    t.run(definition, { body: bodies.push(body) - 1 } as never) as Promise<any>;
  await t.seed(companies, { id: "c", name: "Acme" });
  await t.seed(deals, {
    id: "d",
    companyId: "c",
    stage: "new",
    amount: 10,
    hot: false,
    tags: ["a"],
    closeAt: null,
    draft: "x",
  });
  return {
    t,
    write: run(write),
    history: (options?: object) => run(look)((ctx) => ctx.deals.history("d", options)),
    get: () => run(look)((ctx) => ctx.deals.find("d")),
    later: (days: number) => t.clock.advance(days * 86_400_000),
  };
}

describe("the history of a table", () => {
  it("says what changed, who did it and in which action", async () => {
    const { write, history } = await open();
    const closeAt = new Date("2027-03-01T00:00:00Z");
    await write((ctx) =>
      ctx.deals.patch("d", { stage: "won", hot: true, tags: ["a", "b"], closeAt, amount: 10 }),
    );
    const [last, first, ...others] = await history();
    expect(last).toMatchObject({ kind: "update", action: "deals.write" });
    expect(last.by).toBeTruthy();
    expect(last.changes).toEqual({
      stage: ["new", "won"],
      hot: [false, true],
      tags: [["a"], ["a", "b"]],
      closeAt: [null, closeAt],
    });
    expect(first).toMatchObject({ kind: "insert", changes: {} });
    expect(others).toEqual([]);
    expect(await history({ limit: 1 })).toEqual([last]);
    expect(await history({ before: last.id })).toEqual([first]);
  });

  it("keeps nothing for a write that changes nothing, nor for a field left out", async () => {
    const { write, history } = await open();
    await write((ctx) => ctx.deals.patch("d", { amount: 10, draft: "y" }));
    expect(await history()).toHaveLength(1);
  });

  it("sees raw SQL, and what a cascade takes to the trash and back", async () => {
    const { write, history } = await open();
    await write((ctx) => ctx.db.updateTable("deals").set({ amount: 12 }).execute());
    await write((ctx) => ctx.deals.delete("d"));
    await write((ctx) => ctx.deals.restore("d"));
    await write((ctx) => ctx.companies.delete("c"));
    expect((await history()).map((e: any) => [e.kind, e.action])).toEqual([
      ["delete", "deals.write"],
      ["restore", "deals.write"],
      ["trash", "deals.write"],
      ["update", "deals.write"],
      ["insert", expect.any(String)],
    ]);
  });

  it("puts a row back as it was, and keeps that too", async () => {
    const { write, history, get } = await open();
    const before = await get();
    const [created] = await history();
    await write((ctx) => ctx.deals.patch("d", { stage: "won", tags: [] }));
    await write((ctx) => ctx.deals.patch("d", { amount: 99 }));
    expect(await write((ctx) => ctx.deals.revert("d", { to: created.id }))).toEqual(before);
    expect((await history())[0].changes).toEqual({
      stage: ["won", "new"],
      tags: [[], ["a"]],
      amount: [99, 10],
    });
  });

  it("brings back a row deleted for good", async () => {
    const { write, history, get } = await open();
    const before = await get();
    const [created] = await history();
    await write((ctx) => ctx.deals.delete("d", { forever: true }));
    expect(await get()).toBeNull();
    await write((ctx) => ctx.deals.revert("d", { to: created.id }));
    expect(await get()).toEqual({ ...before, draft: null });
  });

  it("refuses an entry that is not there, a deletion, a row in the trash", async () => {
    const { write, history } = await open();
    const [created] = await history();
    const back = (to: number) => write((ctx) => ctx.deals.revert("d", { to }));
    await expect(back(999)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await write((ctx) => ctx.deals.delete("d"));
    await expect(back(created.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await write((ctx) => ctx.deals.delete("d", { forever: true }));
    const [deleted] = await history();
    await expect(back(deleted.id)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(write((ctx) => ctx.companies.history("c"))).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("forgets at night what is older than its days", async () => {
    const { t, write, history, later } = await open();
    later(20);
    await write((ctx) => ctx.deals.patch("d", { amount: 11 }));
    later(15);
    await t.nightly();
    expect((await history()).map((e: any) => e.kind)).toEqual(["update"]);
  });

  it("leaves nothing of an action that fails", async () => {
    const { write, history } = await open();
    const failed = write(async (ctx) => {
      await ctx.deals.patch("d", { amount: 11 });
      expect(await ctx.deals.history("d")).toHaveLength(2);
      throw new Error("no");
    });
    await expect(failed).rejects.toThrow("no");
    expect(await history()).toHaveLength(1);
  });
});
