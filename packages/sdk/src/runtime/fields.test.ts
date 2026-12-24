import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import type { Context, CustomValues } from "../context.ts";
import { action, app, one, query, table } from "../index.ts";
import { testApp } from "../testing.ts";
import { tableSql } from "./migrations.ts";

const Company = z.object({ id: z.string(), name: z.string() });
const companies = table("field_companies", {
  row: Company,
  customFields: true,
  history: true,
});
const deals = table("field_deals", {
  row: z.object({ id: z.string(), companyId: z.string() }),
  relations: { company: one("field_companies", { by: "companyId" }) },
});

declare module "../context.ts" {
  interface AppTables {
    field_companies: typeof companies;
    field_deals: typeof deals;
  }
}

/** One action and one query that run what a test gives them. */
let work: (ctx: Context) => Promise<unknown>;
const run = action(
  {
    name: "run",
    description: "Runs.",
    access: "write",
    input: z.object({}),
    output: z.any(),
  },
  (_input, ctx) => work(ctx as Context),
);
const look = query(
  {
    name: "look",
    description: "Reads.",
    access: "read",
    input: z.object({ filter: companies.filter(["name", "custom"]) }),
    output: companies.pageOf(),
  },
  ({ filter }, ctx) => (ctx as Context).field_companies.page({ where: filter }),
);

function start() {
  const t = testApp({
    app: app({ id: "test.fields", name: "Fields", permissions: {} } as never),
    definitions: [companies, deals, run, look],
  });
  const go = <T>(code: (ctx: Context) => Promise<T>): Promise<T> => {
    work = code;
    return t.run(run, {}) as Promise<T>;
  };
  return { t, go };
}

const region = { label: "Region", type: "choice", options: ["North", "South"] } as const;

describe("custom fields", () => {
  it("adds a column that a table with rows can take", () => {
    expect(tableSql(companies)[0]).toContain(`"custom" TEXT NOT NULL DEFAULT '{}'`);
  });

  it("defines a field, writes it, filters and sorts on it", async () => {
    const { t, go } = start();
    const { r, n, tags } = await go(async ({ field_companies: c }) => {
      const r = await c.fields.define(region);
      const n = await c.fields.define({ label: "Staff", type: "number", fast: true });
      const tags = await c.fields.define({ label: "Tags", type: "choices", options: ["a", "b"] });
      await c.insert({ id: "1", name: "One", custom: { [r.id]: "North", [n.id]: 5 } });
      await c.insertMany([
        { id: "2", name: "Two", custom: { [r.id]: "South", [n.id]: 40, [tags.id]: ["a", "b"] } },
        { id: "3", name: "Three" },
      ]);
      await c.patch("1", { custom: { [tags.id]: ["b"] } });
      return { r, n, tags };
    });
    expect(r.id).toMatch(/^cf_[a-z0-9]{8}$/);
    const ids = (where: object, orderBy?: object) =>
      go(async ({ field_companies: c }) =>
        (await c.list({ where, orderBy } as never)).map((x: { id: string }) => x.id),
      );
    expect(await ids({ custom: { [r.id]: "North" } })).toEqual(["1"]);
    expect(await ids({ custom: { [r.id]: { ne: "North" } } })).toEqual(["2", "3"]);
    expect(await ids({ custom: { [r.id]: null } })).toEqual(["3"]);
    expect(await ids({ custom: { [n.id]: { gt: 5 } } })).toEqual(["2"]);
    expect(await ids({ custom: { [tags.id]: { has: "a" } } })).toEqual(["2"]);
    expect(await ids({ NOT: { custom: { [tags.id]: { has: "a" } } } })).toEqual(["1", "3"]);
    expect(await ids({ name: { ne: "" } }, { custom: { [n.id]: "desc" } })).toEqual([
      "2",
      "1",
      "3",
    ]);
    const pages = await go(async ({ field_companies: c }) => {
      const seen: string[] = [];
      let after: string | null = null;
      do {
        const page: { rows: { id: string }[]; next: string | null } = await c.page({
          orderBy: { custom: { [r.id]: "a-z" } },
          limit: 1,
          after,
        });
        seen.push(...page.rows.map((x) => x.id));
        after = page.next;
      } while (after !== null);
      return seen;
    });
    expect(pages).toEqual(["1", "2", "3"]);
    const page = await t.run(look, { filter: { custom: { [r.id]: { in: ["South"] } } } });
    expect(page.rows).toEqual([
      { id: "2", name: "Two", custom: { [r.id]: "South", [n.id]: 40, [tags.id]: ["a", "b"] } },
    ]);
    // A text that reads like a number stays a text, in a filter that a page sends.
    expect((await t.run(look, { filter: { name: "1" } })).rows).toEqual([]);
    await expect(t.run(look, { filter: { custom: { x: "a" } } })).rejects.toThrow("input");
  });

  it("filters through a relation", async () => {
    const { go } = start();
    const found = await go(async ({ field_companies: c, field_deals: d }) => {
      const { id } = await c.fields.define(region);
      await c.insert({ id: "1", name: "One", custom: { [id]: "North" } });
      await c.insert({ id: "2", name: "Two" });
      await d.insert({ id: "d1", companyId: "1" });
      await d.insert({ id: "d2", companyId: "2" });
      return d.list({ where: { company: { custom: { [id]: "North" } } }, with: { company: true } });
    });
    expect(found.map((x) => [x.id, Object.values(x.company.custom)])).toEqual([["d1", ["North"]]]);
  });

  it("refuses a value that the field does not take", async () => {
    const { go } = start();
    const { r, day, link, site } = await go(async ({ field_companies: c }) => {
      await c.insert({ id: "1", name: "One" });
      return {
        r: (await c.fields.define(region)).id,
        day: (await c.fields.define({ label: "Renewal", type: "date" })).id,
        link: (await c.fields.define({ label: "Parent", type: "link", to: "field_companies" })).id,
        site: (await c.fields.define({ label: "Site", type: "url" })).id,
      };
    });
    const put = (custom: Record<string, never>) =>
      go(({ field_companies: c }) => c.patch("1", { custom }));
    const wrong: [Record<string, unknown>, string][] = [
      [{ [r]: "East" }, "`Region`"],
      [{ [day]: "tomorrow" }, "`Renewal`"],
      [{ [link]: "nobody" }, "No row `nobody`"],
      [{ [site]: "javascript:alert(1)" }, "`Site`"],
      [{ cf_00000000: "x" }, "no custom field"],
    ];
    for (const [custom, message] of wrong)
      await expect(put(custom as never)).rejects.toThrow(message);
    await put({ [day]: "2026-12-24", [link]: "1", [site]: "https://example.com" } as never);
    await put({ [day]: null } as never);
    const row = await go(({ field_companies: c }) => c.get("1"));
    expect(row.custom).toEqual({ [link]: "1", [site]: "https://example.com" });
    await expect(
      go(({ field_companies: c }) => c.list({ where: { custom: { [r]: 3 } } })),
    ).rejects.toThrow("compared with a string");
  });

  it("keeps the custom fields that a whole row does not name", async () => {
    const { go } = start();
    const row = await go(async ({ field_companies: c }) => {
      const { id } = await c.fields.define(region);
      await c.insert({ id: "1", name: "One", custom: { [id]: "North" } });
      const updated = await c.update({ id: "1", name: "Uno" });
      await c.save({ id: "1", name: "Un" });
      expect(Object.values(updated.custom)).toEqual(["North"]);
      expect(
        await c.updateMany({ where: { name: "Un" }, set: { custom: { [id]: "South" } } }),
      ).toBe(1);
      return c.get("1");
    });
    expect([row.name, Object.values(row.custom)]).toEqual(["Un", ["South"]]);
    // The history keeps them, and gives them back.
    const back = await go(async ({ field_companies: c }) => {
      const [last, , , first] = await c.history("1");
      expect(Object.keys(last!.changes)).toEqual(["custom"]);
      return c.revert("1", { to: first!.id });
    });
    expect([back.name, Object.values(back.custom)]).toEqual(["One", ["North"]]);
  });

  it("renames a field, hides it when removed, and forgets it 30 days later", async () => {
    const { t, go } = start();
    const id = await go(async ({ field_companies: c }) => {
      const { id } = await c.fields.define(region);
      await c.insert({ id: "1", name: "One", custom: { [id]: "North" } });
      await c.fields.update(id, { label: "Area", options: ["South"] });
      return id;
    });
    const fields = (removed = false) => go(({ field_companies: c }) => c.fields.list({ removed }));
    expect(await fields()).toEqual([
      { id, label: "Area", type: "choice", options: ["South"], fast: false },
    ]);
    // What the row already holds does not hold its other changes back.
    await go(async ({ field_companies: c }) => c.update({ ...(await c.get("1")), name: "Uno" }));
    await expect(
      go(({ field_companies: c }) => c.fields.define({ label: "area", type: "text" })),
    ).rejects.toThrow("already has");
    await go(({ field_companies: c }) => c.fields.remove(id));
    expect(await fields()).toEqual([]);
    expect((await fields(true)).map((f) => f.id)).toEqual([id]);
    await expect(
      go(({ field_companies: c }) => c.list({ where: { custom: { [id]: "North" } } })),
    ).rejects.toThrow("no custom field");
    await go(({ field_companies: c }) => c.fields.restore(id));
    expect(await fields()).toHaveLength(1);
    await go(({ field_companies: c }) => c.fields.remove(id));
    t.clock.advance(29 * 86_400_000);
    await t.nightly();
    expect((await t.rows(companies))[0]).toMatchObject({ custom: { [id]: "North" } });
    t.clock.advance(2 * 86_400_000);
    await t.nightly();
    expect((await t.rows(companies))[0]).toMatchObject({ custom: {} });
    expect(await fields(true)).toEqual([]);
  });

  it("uses an index for a fast field, and none once it is not", async () => {
    const { go } = start();
    const id = await go(
      async ({ field_companies: c }) =>
        (await c.fields.define({ label: "Staff", type: "number", fast: true })).id,
    );
    const plan = () =>
      go(async ({ db }) => {
        const { sql } = await import("kysely");
        const query = sql.raw(
          `EXPLAIN QUERY PLAN SELECT * FROM "field_companies" WHERE "field_companies"."custom" ->> '$.${id}' = 3 ORDER BY "createdAt" DESC`,
        );
        const { rows } = await query.execute(db);
        return String((rows[0] as { detail: string }).detail);
      });
    expect(await plan()).toContain(`USING INDEX _sf_field_${id}`);
    await go(({ field_companies: c }) => c.fields.update(id, { fast: false }));
    expect(await plan()).not.toContain("_sf_field_");
  });

  it("types `custom`, and says when a table takes no custom field", async () => {
    const { go } = start();
    await expect(
      go(({ field_deals: d }) => d.fields.define({ label: "X", type: "text" })),
    ).rejects.toThrow("customFields: true");
    expect(() =>
      table("x", { row: Company.extend({ custom: z.string() }), customFields: true }),
    ).toThrow("names `custom`");
    expectTypeOf<z.output<typeof companies.row>["custom"]>().toEqualTypeOf<CustomValues>();
  });
});
