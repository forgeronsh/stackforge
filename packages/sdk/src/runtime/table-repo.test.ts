import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, query, table } from "../index.ts";
import { testApp } from "../testing.ts";

const Deal = z.object({
  id: z.string(),
  name: z.string(),
  stage: z.enum(["new", "won", "lost"]),
  amount: z.number().nullable(),
  tags: z.array(z.string()),
  hot: z.boolean(),
  closeAt: z.date().nullable(),
});
type DealRow = z.output<typeof Deal>;
const deals = table("deals", {
  description: "Deals.",
  row: Deal,
  indexes: [["stage"]],
  unique: [["name"]],
});

const crm = app({ id: "test.crm", name: "CRM", description: "Deals.", permissions: {} } as never);

/** Lines run as the code of an action, or of a query, picked by their number. */
const bodies: ((deals: any) => unknown)[] = [];
const code = (kind: any, access: string) =>
  kind(
    {
      name: `deals.${access}`,
      description: "Runs.",
      access,
      input: z.object({ body: z.int() }),
      output: z.any(),
    },
    async ({ body }: { body: number }, ctx: { deals: unknown }) => bodies[body]!(ctx.deals),
  );
const reads = code(query, "read");
const writes = code(action, "write");

const deal = (id: string, values: Partial<DealRow> = {}): DealRow => ({
  id,
  name: id,
  stage: "new",
  amount: null,
  tags: [],
  hot: false,
  closeAt: null,
  ...values,
});

async function open(rows: DealRow[]) {
  const t = testApp({ app: crm, definitions: [deals, reads, writes] });
  for (const row of rows) await t.seed(deals, row);
  const run = (definition: any) => (body: (deals: any) => any) =>
    t.run(definition, { body: bodies.push(body) - 1 } as never) as Promise<any>;
  const read = run(reads);
  const write = run(writes);
  const ids = async (where: object) =>
    ((await read((d) => d.list({ where, orderBy: { id: "asc" } }))) as DealRow[])
      .map((r) => r.id)
      .join("");
  return { read, write, ids };
}

describe("where", () => {
  const rows = [
    deal("a", { amount: 10, tags: ["x", "y"], stage: "new", name: "École du Nord" }),
    deal("b", { amount: 20, tags: ["y"], stage: "won", hot: true, name: "Œuvres" }),
    deal("c", { amount: null, stage: "lost", closeAt: new Date("2026-03-01"), name: "Zoé" }),
  ];

  it.each([
    [{}, "abc"],
    [{ stage: "won" }, "b"],
    [{ amount: null }, "c"],
    [{ hot: true }, "b"],
    [{ amount: { gt: 10 } }, "b"],
    [{ amount: { gte: 10, lt: 20 } }, "a"],
    // What has no value is another value: it does not disappear.
    [{ amount: { ne: 10 } }, "bc"],
    [{ amount: { notIn: [10] } }, "bc"],
    [{ amount: { notIn: [10, null] } }, "b"],
    [{ amount: { in: [20, null] } }, "bc"],
    [{ amount: { in: [] } }, ""],
    [{ amount: { notIn: [] } }, "abc"],
    [{ tags: { has: "x" } }, "a"],
    [{ tags: { hasAny: ["x", "y"] } }, "ab"],
    [{ tags: { hasAll: ["x", "y"] } }, "a"],
    [{ name: { contains: "ecole" } }, "a"],
    [{ name: { startsWith: "oeu" } }, "b"],
    [{ name: { startsWith: "nord" } }, ""],
    [{ closeAt: { lte: new Date("2026-03-01") } }, "c"],
    [{ closeAt: { gte: "2026-03-01" } }, "c"],
    [{ createdAt: { gt: "2020-01-01" } }, "abc"],
    [{ OR: [{ stage: "won" }, { amount: null }] }, "bc"],
    [{ OR: [] }, ""],
    [{ NOT: { amount: { gt: 10 } } }, "ac"],
    [{ AND: [{ hot: false }, { tags: { has: "y" } }] }, "a"],
  ])("%j", async (where, expected) => {
    const { ids } = await open(rows);
    expect(await ids(where)).toBe(expected);
  });

  it("takes thousands of values", async () => {
    const { ids } = await open(rows);
    const many = [...Array(5000).keys()].map(String);
    expect(await ids({ id: { in: [...many, "a", "c"] } })).toBe("ac");
    expect(await ids({ amount: { in: many.map(Number) } })).toBe("ab");
  });

  it.each([
    [{ stage: undefined }, "undefined, which would match every row"],
    [{ amount: { gt: undefined } }, "`gt` of the filter on `amount` is undefined"],
    [{ stgae: "won" }, "no field `stgae`: it has `id`, `name`, `stage`"],
    [{ amount: { above: 1 } }, "no operator `above`"],
    [{ name: { has: "x" } }, "on a list field"],
    [{ tags: { contains: "x" } }, "on a text field"],
  ])("refuses %j", async (where, message) => {
    const { ids } = await open(rows);
    await expect(ids(where)).rejects.toThrow(message);
  });
});

describe("order and pages", () => {
  it("sorts text as a dictionary, on request", async () => {
    const names = ["Zoé", "eric", "Œdipe", "Élodie", "Paul", "Fabien"];
    const { read } = await open(names.map((name, i) => deal(`d${i}`, { name })));
    const sorted = await read((d) => d.list({ orderBy: { name: "a-z" } }));
    expect((sorted as DealRow[]).map((r) => r.name)).toEqual([
      "Élodie",
      "eric",
      "Fabien",
      "Œdipe",
      "Paul",
      "Zoé",
    ]);
  });

  it.each(["asc", "desc"])("gives every row once, %s, empty values last", async (direction) => {
    const amounts = [5, null, 3, 5, null, 1, 5, 2, null, 4];
    const { read } = await open(amounts.map((amount, i) => deal(`d${i}`, { amount })));
    for (const limit of [1, 3, 4]) {
      const seen: DealRow[] = [];
      let after: string | null = null;
      do {
        const page: any = await read((d) =>
          d.page({ orderBy: { amount: direction }, limit, after }),
        );
        seen.push(...page.rows);
        after = page.next;
      } while (after !== null);
      const sorted = amounts.filter((a) => a !== null).sort((a, b) => a - b);
      if (direction === "desc") sorted.reverse();
      expect(seen.map((r) => r.amount)).toEqual([...sorted, null, null, null]);
      expect(new Set(seen.map((r) => r.id)).size).toBe(amounts.length);
    }
  });

  it("goes on after a text sorted as a dictionary", async () => {
    const { read } = await open(["Éa", "eb", "Ec"].map((name, i) => deal(`d${i}`, { name })));
    const first: any = await read((d) => d.page({ orderBy: { name: "a-z" }, limit: 2 }));
    const next: any = await read((d) =>
      d.page({ orderBy: { name: "a-z" }, limit: 2, after: first.next }),
    );
    expect(next).toMatchObject({ rows: [{ name: "Ec" }], next: null });
    await expect(read((d) => d.page({ after: first.next }))).rejects.toThrow("another `orderBy`");
    await expect(read((d) => d.page({ after: "nope" }))).rejects.toThrow("not a cursor");
  });

  it("refuses an endless list, and reads it with each", async () => {
    const { read, write } = await open([]);
    await write((d) => d.insertMany([...Array(1001).keys()].map((i) => deal(`d${i}`))));
    await expect(read((d) => d.list())).rejects.toThrow("more than 1000 rows");
    expect(await read((d) => d.list({ limit: 1001 }))).toHaveLength(1001);
    const all = await read(async (d) => {
      let n = 0;
      for await (const _ of d.each()) n += 1;
      return n;
    });
    expect(all).toBe(1001);
  });
});

describe("writes", () => {
  it("are read by the action that made them, and undone when it fails", async () => {
    const { read, write } = await open([]);
    const seen = await write(async (d) => {
      await d.insert(deal("a", { amount: 1 }));
      await d.patch("a", { amount: 2 });
      return [await d.get("a"), await d.count({ amount: 2 })];
    });
    expect(seen).toMatchObject([{ amount: 2 }, 1]);
    const failed = write(async (d) => {
      await d.insert(deal("b"));
      expect(await d.count()).toBe(2);
      throw new Error("stop");
    });
    await expect(failed).rejects.toThrow("stop");
    expect(await read((d) => d.count())).toBe(1);
  });

  it("say at the next read that a value is taken", async () => {
    const { write } = await open([deal("a", { name: "same" })]);
    const twice = write(async (d) => {
      await d.insert(deal("b", { name: "same" }));
      return d.count();
    });
    await expect(twice).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("number rows without a gap when many actions run at once", async () => {
    const { read, write } = await open([]);
    const take = () =>
      write(async (d) => {
        for (let i = 0; i < 5; i += 1) {
          const [last] = await d.aggregate({ max: ["amount"] });
          const amount = (last.max.amount ?? 0) + 1;
          await d.insert(deal(`d${amount}`, { amount }));
        }
      });
    await Promise.all([take(), take(), take(), take()]);
    const rows = (await read((d) => d.list({ orderBy: { amount: "asc" } }))) as DealRow[];
    expect(rows.map((r) => r.amount)).toEqual([...Array(20).keys()].map((i) => i + 1));
  });

  it("change or delete the rows that match, never all of them by mistake", async () => {
    const { ids, write } = await open([
      deal("a"),
      deal("b", { stage: "won" }),
      deal("c", { stage: "won" }),
    ]);
    const changed = await write((d) =>
      d.updateMany({ where: { stage: "won" }, set: { amount: 7, tags: ["t"] } }),
    );
    expect(changed).toBe(2);
    expect(await ids({ amount: 7, tags: { has: "t" } })).toBe("bc");
    expect(await write((d) => d.deleteMany({ where: { stage: "won" } }))).toBe(2);
    expect(await ids({})).toBe("a");
    await expect(write((d) => d.deleteMany({ where: {} }))).rejects.toThrow("every row");
    await expect(write((d) => d.patch("a", { stage: "gone" }))).rejects.toThrow("`stage`");
    await expect(write((d) => d.patch("a", { id: "z" }))).rejects.toThrow("never changes");
    await expect(write((d) => d.patch("z", { amount: 1 }))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("insert many rows with every kind of value", async () => {
    const { read, write } = await open([]);
    const row = deal("a", { amount: 1.5, tags: ['"', "é"], hot: true, closeAt: new Date(0) });
    await write((d) => d.insertMany([row, deal("b")]));
    expect(await read((d) => d.list({ orderBy: { id: "asc" } }))).toEqual([row, deal("b")]);
  });
});

it("aggregates by field", async () => {
  const { read } = await open([
    deal("a", { amount: 1 }),
    deal("b", { amount: 2 }),
    deal("c", { stage: "won" }),
  ]);
  expect(
    await read((d) =>
      d.aggregate({ by: ["stage"], count: true, sum: ["amount"], max: ["amount"] }),
    ),
  ).toEqual([
    { stage: "new", count: 2, sum: { amount: 3 }, max: { amount: 2 } },
    { stage: "won", count: 1, sum: { amount: 0 }, max: { amount: null } },
  ]);
  expect(await read((d) => d.aggregate({ count: true, where: { hot: true } }))).toEqual([
    { count: 0 },
  ]);
  await expect(read((d) => d.aggregate({ by: ["stage"] }))).rejects.toThrow("computes something");
});

it("gives queries the schema of a filter and of a page", async () => {
  const list = query(
    {
      name: "deals.list",
      description: "Lists.",
      access: "read",
      input: z.object({
        filter: deals.filter(["stage", "amount", "tags", "createdAt"]).optional(),
        after: z.string().optional(),
      }),
      output: deals.pageOf(),
    },
    ({ filter, after }, { deals: rows }) => rows.page({ where: filter, after, limit: 1 }),
  );
  const t = testApp({ app: crm, definitions: [deals, list] });
  await t.seed(deals, deal("a", { amount: 5 }));
  await t.seed(deals, deal("b", { amount: 5 }));
  const filter = { amount: { gte: 5 }, createdAt: { gt: "2020-01-01" }, OR: [{ stage: "new" }] };
  const first = await t.run(list, { filter } as never);
  expect(first.rows).toHaveLength(1);
  const last = await t.run(list, { filter, after: first.next } as never);
  expect(last).toMatchObject({ rows: [{ id: "b" }], next: null });
  await expect(t.run(list, { filter: { hot: true } } as never)).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  expect(z.toJSONSchema(deals.filter(["stage"]))).toMatchObject({ type: "object" });
  expect(() => deals.filter(["nope" as never])).toThrow("does not have");
});
