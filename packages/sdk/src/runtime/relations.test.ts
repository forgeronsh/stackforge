import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, many, one, query, table, tableSql, type TableDefinition } from "../index.ts";
import { testApp } from "../testing.ts";

const Company = z.object({
  id: z.string(),
  name: z.string(),
  country: z.string(),
  since: z.date().nullable(),
});
const companies = table("companies", {
  row: Company,
  relations: { deals: many("deals", { by: "companyId" }) },
});
const deals = table("deals", {
  row: z.object({
    id: z.string(),
    companyId: z.string(),
    ownerId: z.string().nullable(),
    amount: z.number(),
    hot: z.boolean(),
    tags: z.array(z.string()),
  }),
  relations: {
    company: one("companies", { by: "companyId" }),
    owner: one("owners", { by: "ownerId", onDelete: "setNull" }),
    notes: many("notes", { by: "dealId" }),
    labels: many("labels", { through: "deal_labels" }),
  },
});
const owners = table("owners", { row: z.object({ id: z.string() }) });
const notes = table("notes", {
  row: z.object({ id: z.string(), dealId: z.string(), text: z.string(), archived: z.boolean() }),
  indexes: [["dealId", "archived"]],
  relations: { deal: one("deals", { by: "dealId", onDelete: "cascade" }) },
});
const labels = table("labels", {
  row: z.object({ id: z.string(), name: z.string() }),
});
const dealLabels = table("deal_labels", {
  row: z.object({ id: z.string(), dealId: z.string(), labelId: z.string() }),
  unique: [["dealId", "labelId"]],
  relations: {
    deal: one("deals", { by: "dealId", onDelete: "cascade" }),
    label: one("labels", { by: "labelId", onDelete: "cascade" }),
  },
});

const tables = [companies, deals, owners, notes, labels, dealLabels];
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

async function open() {
  const t = testApp({ app: crm, definitions: [...tables, reads, writes] });
  const run = (definition: any) => (body: (ctx: any) => any) =>
    t.run(definition, { body: bodies.push(body) - 1 } as never) as Promise<any>;
  await t.seed(companies, {
    id: "fr",
    name: "A",
    country: "FR",
    since: new Date("2020-01-02T00:00:00Z"),
  });
  await t.seed(companies, { id: "de", name: "B", country: "DE", since: null });
  await t.seed(owners, { id: "o" });
  const deal = { ownerId: null, amount: 1.5, hot: true, tags: ["x"] };
  await t.seed(deals, { ...deal, id: "d1", companyId: "fr", ownerId: "o" });
  await t.seed(deals, { ...deal, id: "d2", companyId: "fr" });
  await t.seed(deals, { ...deal, id: "d3", companyId: "de" });
  for (const [id, archived] of [
    ["n1", false],
    ["n2", true],
    ["n3", false],
  ] as const)
    await t.seed(notes, { id, dealId: "d1", text: `${id} "é"`, archived });
  await t.seed(notes, { id: "n4", dealId: "d2", text: "", archived: true });
  await t.seed(labels, { id: "l1", name: "One" });
  await t.seed(labels, { id: "l2", name: "Two" });
  await t.seed(dealLabels, { id: "x1", dealId: "d1", labelId: "l1" });
  await t.seed(dealLabels, { id: "x2", dealId: "d1", labelId: "l2" });
  await t.seed(dealLabels, { id: "x3", dealId: "d3", labelId: "l2" });
  return { t, read: run(reads), write: run(writes) };
}

describe("the migration", () => {
  it("makes a key, and an index on it unless one starts with it", () => {
    const [create, ...indexes] = tableSql(deals);
    expect(create).toContain('"companyId" TEXT NOT NULL REFERENCES "companies" ("id")');
    expect(create).toContain('"ownerId" TEXT REFERENCES "owners" ("id") ON DELETE SET NULL');
    expect(indexes).toEqual([
      'CREATE INDEX "deals_companyId" ON "deals" ("companyId")',
      'CREATE INDEX "deals_ownerId" ON "deals" ("ownerId")',
    ]);
    expect(tableSql(notes).slice(1)).toEqual([
      'CREATE INDEX "notes_dealId_archived" ON "notes" ("dealId", "archived")',
    ]);
  });
});

describe("the database", () => {
  it("refuses a row that points nowhere, also when it is read back at once", async () => {
    const { write } = await open();
    const lost = { id: "n9", dealId: "nobody", text: "", archived: false };
    const refused = {
      code: "INVALID_INPUT",
      message: "A row of `notes` points at a row that does not exist.",
    };
    await expect(write((ctx) => ctx.notes.insert(lost))).rejects.toMatchObject(refused);
    await expect(
      write(async (ctx) => {
        await ctx.notes.insertMany([lost]);
        return ctx.notes.count();
      }),
    ).rejects.toMatchObject(refused);
  });

  it("refuses to delete what others point at, cascades or empties where asked", async () => {
    const { t, write } = await open();
    await expect(write((ctx) => ctx.companies.delete("fr"))).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await write((ctx) => ctx.owners.delete("o"));
    expect((await t.rows(deals)).map((d) => d["ownerId"])).toEqual([null, null, null]);
    await write((ctx) => ctx.deals.deleteMany({ where: { companyId: "fr" } }));
    expect(await t.rows(notes)).toEqual([]);
    expect(await t.rows(dealLabels)).toHaveLength(1);
    await write((ctx) => ctx.companies.delete("fr"));
  });

  it("takes a parent and its children in one action", async () => {
    const { t, write } = await open();
    await write(async (ctx) => {
      await ctx.companies.insert({ id: "new", name: "N", country: "FR", since: null });
      const deal = { companyId: "new", ownerId: null, amount: 0, hot: false, tags: [] };
      await ctx.deals.insert({ ...deal, id: "d9" });
      expect((await ctx.deals.get("d9", { with: { company: true } })).company.name).toBe("N");
    });
    expect(await t.rows(deals)).toHaveLength(4);
  });
});

describe("with", () => {
  it("loads what a row points at and what points at it, decoded", async () => {
    const { read } = await open();
    const found = await read((ctx) =>
      ctx.deals.list({
        orderBy: { id: "asc" },
        with: {
          company: true,
          owner: true,
          notes: { where: { archived: false }, orderBy: { id: "desc" }, limit: 1 },
          labels: { orderBy: { name: "z-a" } },
        },
      }),
    );
    expect(found[0]).toEqual({
      id: "d1",
      companyId: "fr",
      ownerId: "o",
      amount: 1.5,
      hot: true,
      tags: ["x"],
      company: { id: "fr", name: "A", country: "FR", since: new Date("2020-01-02T00:00:00Z") },
      owner: { id: "o" },
      notes: [{ id: "n3", dealId: "d1", text: 'n3 "é"', archived: false }],
      labels: [
        { id: "l2", name: "Two" },
        { id: "l1", name: "One" },
      ],
    });
    expect(found[1]).toMatchObject({ owner: null, notes: [], labels: [] });
  });

  it("goes as deep as asked, on a page too", async () => {
    const { read } = await open();
    const { rows, next } = await read((ctx) =>
      ctx.companies.page({
        limit: 1,
        orderBy: { name: "a-z" },
        with: { deals: { with: { notes: { with: { deal: { with: { company: true } } } } } } },
      }),
    );
    expect(rows[0].deals.map((d: any) => d.notes.length)).toEqual([3, 1]);
    expect(rows[0].deals[0].notes[0].deal.company.id).toBe("fr");
    const second = await read((ctx) =>
      ctx.companies.page({ after: next, orderBy: { name: "a-z" }, with: { deals: true } }),
    );
    expect(second.rows[0].deals.map((d: any) => d.id)).toEqual(["d3"]);
  });

  it("carries rows of a hundred columns", async () => {
    const fields = Object.fromEntries([...Array(95).keys()].map((i) => [`f${i}`, z.int()]));
    const wide = table("wide", {
      row: z.object({ id: z.string(), ...fields }),
      relations: { self: one("wide", { by: "id" }) },
    }) as unknown as TableDefinition;
    const t = testApp({ app: crm, definitions: [wide, reads] });
    const values = Object.fromEntries(Object.keys(fields).map((f, i) => [f, i]));
    await t.seed(wide, { id: "w", ...values });
    const body = bodies.push((ctx) => ctx.wide.get("w", { with: { self: true } })) - 1;
    expect(await t.run(reads, { body } as never)).toMatchObject({ self: { id: "w", ...values } });
  });

  it("refuses more than a thousand rows without a limit", async () => {
    const { read, write } = await open();
    await write((ctx) =>
      ctx.notes.insertMany(
        [...Array(1000).keys()].map((i) => ({
          id: `m${i}`,
          dealId: "d1",
          text: "",
          archived: false,
        })),
      ),
    );
    await expect(
      read((ctx) => ctx.deals.get("d1", { with: { notes: true } })),
    ).rejects.toMatchObject({ code: "TOO_LARGE" });
    const { notes: some } = await read((ctx) =>
      ctx.deals.get("d1", { with: { notes: { limit: 1002 } } }),
    );
    expect(some).toHaveLength(1002);
  });

  it.each([
    [{ supplier: true }, "no relation `supplier`"],
    [{ company: { limit: 3 } }, "no option `limit`"],
    [{ notes: { limit: -1 } }, "whole number"],
  ])("refuses %j", async (asked, message) => {
    const { read } = await open();
    await expect(read((ctx) => ctx.deals.list({ with: asked }))).rejects.toThrow(message);
  });
});

describe("where", () => {
  it.each([
    [{ company: { country: "FR" } }, "d1 d2"],
    [{ company: { name: { contains: "b" } } }, "d3"],
    [{ owner: null }, "d2 d3"],
    [{ owner: {} }, "d1"],
    [{ notes: { some: { archived: true } } }, "d1 d2"],
    [{ notes: { none: { archived: false } } }, "d2 d3"],
    [{ notes: { some: {}, none: { archived: false } } }, "d2"],
    [{ labels: { some: { name: "One" } } }, "d1"],
    [{ NOT: { labels: { some: {} } } }, "d2"],
    [{ OR: [{ company: { country: "DE" } }, { notes: { some: { id: "n1" } } }] }, "d1 d3"],
    [{ company: { deals: { some: { labels: { some: { id: "l2" } } } } } }, "d1 d2 d3"],
  ])("%j", async (where, expected) => {
    const { read } = await open();
    const rows = await read((ctx) => ctx.deals.list({ where, orderBy: { id: "asc" } }));
    expect(rows.map((r: { id: string }) => r.id).join(" ")).toBe(expected);
    expect(await read((ctx) => ctx.deals.count(where))).toBe(rows.length);
  });

  it("chooses the rows of a write too", async () => {
    const { t, write } = await open();
    const where = { company: { country: "FR" } };
    expect(await write((ctx) => ctx.deals.updateMany({ where, set: { amount: 9 } }))).toBe(2);
    expect((await t.rows(deals)).map((d) => d["amount"])).toEqual([9, 9, 1.5]);
  });

  it("asks how for a relation that gives many rows", async () => {
    const { read } = await open();
    await expect(
      read((ctx) => ctx.deals.list({ where: { notes: { archived: true } } })),
    ).rejects.toThrow("{ some: { ... } }");
  });
});

describe("a relation that leads nowhere is refused when the app starts", () => {
  const row = z.object({ id: z.string(), aId: z.string() });
  const start = (relations: Record<string, any>, ...others: any[]) => {
    const b = table("b", { row, relations });
    return () => testApp({ app: crm, definitions: [b, ...others] });
  };
  const a = table("a", { row: z.object({ id: z.string() }) });

  it.each([
    [{ a: one("nope", { by: "aId" }) }, "no table is named `nope`"],
    [{ a: one("a", { by: "nope" }) }, "no field `nope`"],
    [{ aId: one("a", { by: "aId" }) }, "already has this name"],
    [{ a: one("a", { by: "aId", onDelete: "setNull" }) }, "nullable"],
    [{ all: many("a", { by: "bId" }) }, 'one("b", { by: "bId" })'],
    [{ all: many("a", { through: "a" }) }, "has no relation"],
  ])("%j", (relations, message) => {
    expect(start(relations, a)).toThrow(message);
  });

  it("asks which key of a table of links to follow", () => {
    const links = table("links", {
      row: z.object({ id: z.string(), fromId: z.string(), toId: z.string() }),
      relations: { from: one("b", { by: "fromId" }), to: one("b", { by: "toId" }) },
    });
    const through = { through: "links" };
    expect(start({ next: many("b", through) }, links)).toThrow("several relations");
    expect(
      start({ next: many("b", { ...through, from: "from", target: "to" }) }, links),
    ).not.toThrow();
  });
});

it("the page of a query says the relations it loads", () => {
  const page = deals.pageOf({ company: Company.nullable() });
  const deal = { id: "d", companyId: "c", ownerId: null, amount: 1, hot: true, tags: [] };
  expect(page.parse({ rows: [{ ...deal, company: null }], next: null }).rows[0]).toEqual({
    ...deal,
    company: null,
  });
  expect(page.safeParse({ rows: [deal], next: null }).success).toBe(false);
});
