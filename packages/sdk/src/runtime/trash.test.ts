import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, many, one, query, table, tableSql } from "../index.ts";
import { testApp } from "../testing.ts";

const trash = { days: 30 };
const id = z.string();
const companies = table("companies", {
  row: z.object({ id, name: z.string() }),
  unique: [["name"]],
  relations: { deals: many("deals", { by: "companyId" }) },
  trash,
});
const deals = table("deals", {
  row: z.object({ id, companyId: id, parentId: id.nullable(), amount: z.int() }),
  relations: {
    company: one("companies", { by: "companyId", onDelete: "cascade" }),
    parent: one("deals", { by: "parentId", onDelete: "cascade" }),
    notes: many("notes", { by: "dealId" }),
    invoices: many("invoices", { by: "dealId" }),
  },
  trash,
});
/** No trash of its own: it stays with its deal, and goes for good with it. */
const notes = table("notes", {
  row: z.object({ id, dealId: id }),
  relations: { deal: one("deals", { by: "dealId", onDelete: "cascade" }) },
});
const invoices = table("invoices", {
  row: z.object({ id, dealId: id }),
  relations: { deal: one("deals", { by: "dealId" }) },
  trash: { days: 90 },
});
const tasks = table("tasks", {
  row: z.object({ id, dealId: id.nullable() }),
  relations: { deal: one("deals", { by: "dealId", onDelete: "setNull" }) },
});

const crm = app({ id: "test.crm", name: "CRM", description: "Deals.", permissions: {} } as never);
const bodies: ((ctx: any) => unknown)[] = [];
const code = (kind: any, access: string) =>
  kind(
    {
      name: `run.${access}`,
      description: "Runs.",
      access,
      input: z.object({ body: z.int() }),
      output: z.any(),
    },
    async ({ body }: { body: number }, ctx: unknown) => bodies[body]!(ctx),
  );
const reads = code(query, "read");
const writes = code(action, "write");

/** Company c > deals d1 > d2 > d3 (each under the one before) and d4; a note on each deal. */
async function open() {
  const t = testApp({
    app: crm,
    definitions: [companies, deals, notes, invoices, tasks, reads, writes],
  });
  const run = (definition: any) => (body: (ctx: any) => any) =>
    t.run(definition, { body: bodies.push(body) - 1 } as never) as Promise<any>;
  await t.seed(companies, { id: "c", name: "Acme" });
  const parents = { d1: null, d2: "d1", d3: "d2", d4: null };
  for (const [deal, parentId] of Object.entries(parents)) {
    await t.seed(deals, { id: deal, companyId: "c", parentId, amount: 1 });
    await t.seed(notes, { id: `n-${deal}`, dealId: deal });
  }
  const read = run(reads);
  const write = run(writes);
  const ids = (name: string, options = {}) =>
    read(async (ctx) =>
      (await ctx[name].list({ orderBy: { id: "asc" }, ...options }))
        .map((r: { id: string }) => r.id)
        .join(" "),
    ) as Promise<string>;
  const later = async (days: number) => {
    t.clock.advance(days * 86_400_000);
    await t.nightly();
  };
  return { t, read, write, ids, later };
}

it("the migration frees what is in the trash from its unique fields", () => {
  const [create, ...indexes] = tableSql(companies);
  expect(create).toContain('"deletedAt" TEXT,\n  "deletedBy" TEXT,\n  "deletedWith" TEXT');
  expect(indexes[0]).toMatch(/^CREATE UNIQUE INDEX .* WHERE "deletedAt" IS NULL$/);
});

describe("a deleted row", () => {
  it("leaves every read, and is found in the trash with who deleted it", async () => {
    const { t, read, write, ids } = await open();
    await write((ctx) => ctx.deals.delete("d4"));
    expect(await ids("deals")).toBe("d1 d2 d3");
    expect(await ids("deals", { trash: "only" })).toBe("d4");
    expect(await ids("deals", { trash: "with" })).toBe("d1 d2 d3 d4");
    const seen = await read(async (ctx) => ({
      found: await ctx.deals.find("d4"),
      count: await ctx.deals.count(),
      sum: await ctx.deals.aggregate({ sum: ["amount"] }),
      page: (await ctx.deals.page({ limit: 10 })).rows.length,
      related: (await ctx.companies.get("c", { with: { deals: true } })).deals.length,
      some: await ctx.companies.count({ deals: { some: { id: "d4" } } }),
      note: (await ctx.notes.get("n-d4", { with: { deal: true } })).deal,
      trashed: await ctx.deals.get("d4", { trash: "with" }),
      since: await ctx.deals.count({ deletedAt: { gte: "2020-01-01" } }, { trash: "only" }),
    }));
    expect(seen).toMatchObject({
      found: null,
      count: 3,
      sum: [{ sum: { amount: 3 } }],
      page: 3,
      related: 3,
      some: 0,
      note: null,
      trashed: { id: "d4", deletedAt: t.clock.now(), deletedBy: expect.any(String) },
      since: 1,
    });
  });

  it("is not changed by what does not see it", async () => {
    const { read, write } = await open();
    await write((ctx) => ctx.deals.delete("d4"));
    await expect(write((ctx) => ctx.deals.patch("d4", { amount: 5 }))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await write(async (ctx) => {
      await ctx.deals.update({ id: "d4", companyId: "c", parentId: null, amount: 5 });
      expect(await ctx.deals.updateMany({ where: { companyId: "c" }, set: { amount: 7 } })).toBe(3);
    });
    const d4 = await read((ctx) => ctx.deals.get("d4", { trash: "only" }));
    expect(d4.amount).toBe(1);
  });

  it("gives its name back, and cannot return once it is taken", async () => {
    const { write } = await open();
    await write((ctx) => ctx.companies.delete("c"));
    await write((ctx) => ctx.companies.insert({ id: "c2", name: "Acme" }));
    await expect(write((ctx) => ctx.companies.restore("c"))).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Another row of `companies` already has this `name`.",
    });
  });
});

describe("a cascade", () => {
  it("goes to the trash and comes back as one, without what was there before", async () => {
    const { write, ids } = await open();
    await write((ctx) => ctx.deals.delete("d4"));
    await write((ctx) => ctx.companies.delete("c"));
    expect(await ids("deals")).toBe("");
    // A table without a trash keeps its rows until the end.
    expect(await ids("notes")).toBe("n-d1 n-d2 n-d3 n-d4");
    await expect(write((ctx) => ctx.deals.restore("d1"))).rejects.toThrow("`companies/c`");
    await expect(write((ctx) => ctx.deals.restore("d4"))).rejects.toThrow(
      "`c` of `companies`, which is in the trash",
    );
    expect(await write((ctx) => ctx.companies.restore("c"))).toEqual({ id: "c", name: "Acme" });
    expect(await ids("deals")).toBe("d1 d2 d3");
    await write((ctx) => ctx.deals.restore("d4"));
    expect(await ids("deals")).toBe("d1 d2 d3 d4");
  });

  it("follows a tree of the same table, each row of a deleteMany on its own", async () => {
    const { write, ids } = await open();
    expect(
      await write((ctx) => ctx.deals.deleteMany({ where: { id: { in: ["d1", "d4"] } } })),
    ).toBe(2);
    expect(await ids("deals")).toBe("");
    await write((ctx) => ctx.deals.restore("d1"));
    expect(await ids("deals")).toBe("d1 d2 d3");
  });

  it("is refused whole when a row still points at one of its rows", async () => {
    const { t, write, ids } = await open();
    await t.seed(invoices, { id: "i", dealId: "d3" });
    await expect(write((ctx) => ctx.companies.delete("c"))).rejects.toMatchObject({
      code: "CONFLICT",
      details: { data: { table: "deals", from: "invoices" } },
    });
    // Caught, it leaves nothing behind in the writes of the action.
    await write(async (ctx) => {
      await ctx.companies.delete("c").catch(() => {});
      await ctx.companies.insert({ id: "c3", name: "Other" });
    });
    expect(await ids("companies")).toBe("c c3");
    expect(await ids("deals")).toBe("d1 d2 d3 d4");
    await write(async (ctx) => {
      await ctx.invoices.delete("i");
      await ctx.companies.delete("c");
    });
    expect(await ids("deals")).toBe("");
  });
});

describe("for good", () => {
  it("the host empties the trash once the days are past, and only then", async () => {
    const { t, write, ids, later } = await open();
    await t.seed(tasks, { id: "t", dealId: "d1" });
    await write((ctx) => ctx.companies.delete("c"));
    await later(29);
    expect(await ids("companies", { trash: "with" })).toBe("c");
    await later(1);
    expect(await ids("companies", { trash: "with" })).toBe("");
    expect(await ids("deals", { trash: "with" })).toBe("");
    expect(await ids("notes")).toBe("");
    expect(await t.rows(tasks)).toEqual([{ id: "t", dealId: null }]);
    expect(t.logs.map((l) => l.message)).toContain("Emptied the trash of `companies`.");
  });

  it("a row held by another in the trash waits for it", async () => {
    const { t, write, ids, later } = await open();
    await t.seed(invoices, { id: "i", dealId: "d4" });
    await write(async (ctx) => {
      await ctx.invoices.delete("i");
      await ctx.deals.delete("d4");
      await ctx.deals.delete("d1");
    });
    await later(30);
    expect(await ids("deals", { trash: "only" })).toBe("d4");
    await later(60);
    expect(await ids("invoices", { trash: "only" })).toBe("");
    expect(await ids("deals", { trash: "only" })).toBe("");
  });

  it("holds the company too when its deal is held, and lets the others go", async () => {
    const { t, write, ids, later } = await open();
    await t.seed(companies, { id: "a", name: "Free" });
    await t.seed(invoices, { id: "i", dealId: "d4" });
    await write(async (ctx) => {
      await ctx.invoices.delete("i");
      await ctx.companies.deleteMany({ where: { id: { in: ["a", "c"] } } });
    });
    await later(30);
    expect(await ids("companies", { trash: "only" })).toBe("c");
    await later(60);
    expect(await ids("companies", { trash: "only" })).toBe("");
  });

  it("an action deletes for good, one row or the whole trash", async () => {
    const { write, ids } = await open();
    await write((ctx) => ctx.deals.delete("d4", { forever: true }));
    expect(await ids("deals", { trash: "with" })).toBe("d1 d2 d3");
    await write((ctx) => ctx.deals.delete("d2"));
    expect(await write((ctx) => ctx.deals.emptyTrash({ id: "nothing" }))).toBe(0);
    expect(await write((ctx) => ctx.deals.emptyTrash())).toBe(2);
    expect(await ids("deals", { trash: "with" })).toBe("d1");
  });
});

it("a table without a trash says so", async () => {
  const { read, write } = await open();
  const refused = { code: "INVALID_INPUT", message: expect.stringContaining("needs a `trash`") };
  await expect(read((ctx) => ctx.notes.list({ trash: "only" }))).rejects.toMatchObject(refused);
  await expect(write((ctx) => ctx.notes.restore("n-d1"))).rejects.toMatchObject(refused);
  await expect(write((ctx) => ctx.notes.emptyTrash())).rejects.toMatchObject(refused);
});
