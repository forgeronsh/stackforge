/** The types an app gets from `stackforge.d.ts`: read by tsc, each expected fault checked. */
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";

import type { Context } from "./context.ts";
import { many, one, table } from "./data.ts";

const companies = table("typed_companies", {
  row: z.object({ id: z.string(), name: z.string(), country: z.enum(["FR", "BE"]) }),
  relations: { deals: many("typed_deals", { by: "companyId" }) },
});
const deals = table("typed_deals", {
  row: z.object({
    id: z.string(),
    companyId: z.string(),
    parentId: z.string().nullable(),
    amount: z.number(),
    tags: z.array(z.string()),
  }),
  relations: {
    company: one("typed_companies", { by: "companyId" }),
    parent: one("typed_deals", { by: "parentId", onDelete: "setNull" }),
  },
  trash: { days: 30 },
});

const notes = table("typed_notes", {
  row: z.object({ id: z.string(), dealId: z.string() }),
  relations: { deal: one("typed_deals", { by: "dealId" }) },
});

const people = table(
  "typed_people",
  {
    row: z.object({ id: z.string(), name: z.string(), pay: z.number().nullable() }),
    relations: { reports: many("typed_reviews", { by: "personId" }) },
  },
  {
    read: ({ person }) =>
      person.has("hr") || { OR: [{ id: person.id }, { reports: { some: {} } }] },
    fields: { pay: { read: ({ person }) => ({ id: person.id }) } },
  },
);
const reviews = table(
  "typed_reviews",
  {
    row: z.object({ id: z.string(), personId: z.string() }),
    relations: { person: one("typed_people", { by: "personId" }) },
  },
  { read: ({ person }) => ({ person: { id: person.id } }) },
);
const Row = z.object({ id: z.string(), pay: z.number().nullable() });
// @ts-expect-error no such field
table("typed_wrong", { row: Row }, { read: () => ({ salary: 1 }) });
// @ts-expect-error a number is not compared with a text
table("typed_wrong", { row: Row }, { read: () => ({ pay: { gte: "1" } }) });

declare module "./context.ts" {
  interface AppTables {
    typed_companies: typeof companies;
    typed_deals: typeof deals;
    typed_notes: typeof notes;
    typed_people: typeof people;
    typed_reviews: typeof reviews;
  }
}

/** Never called: its types are the test. */
async function code({
  typed_deals: deals,
  typed_companies: companies,
  typed_notes: notes,
  typed_reviews: reviews,
  other,
}: Context) {
  const [plain] = await deals.list({ where: { amount: { gte: 10 }, tags: { has: "a" } } });
  expectTypeOf(plain!.amount).toEqualTypeOf<number>();
  // @ts-expect-error the relation was not asked for
  void plain!.company;

  const [deal] = await deals.list({
    where: { company: { country: "FR" }, OR: [{ parent: null }, { parentId: null }] },
    with: { company: { with: { deals: { limit: 3, orderBy: { amount: "desc" } } } }, parent: true },
  });
  expectTypeOf(deal!.company.country).toEqualTypeOf<"FR" | "BE">();
  expectTypeOf(deal!.company.deals[0]!.amount).toEqualTypeOf<number>();
  expectTypeOf(deal!.parent).toBeNullable();

  const [note] = await notes.list({ with: { deal: true } });
  // @ts-expect-error the deal may be in the trash
  void note!.deal.amount;

  const company = await companies.get("c", { with: { deals: true } });
  expectTypeOf(company.deals[0]!.tags).toEqualTypeOf<string[]>();
  await companies.list({ where: { deals: { some: { amount: { gt: 1 } }, none: {} } } });

  const [gone] = await deals.list({ trash: "only" });
  expectTypeOf(gone!.deletedAt).toEqualTypeOf<Date | null>();
  await deals.patch("d", { amount: 2 });
  for await (const each of deals.each({ with: { company: true } }))
    expectTypeOf(each.company.name).toEqualTypeOf<string>();

  // @ts-expect-error no such field
  await deals.list({ where: { total: 1 } });
  // @ts-expect-error a number is not compared with a text
  await deals.list({ where: { amount: { gte: "10" } } });
  // @ts-expect-error no such value
  await deals.list({ where: { company: { country: "XX" } } });
  // @ts-expect-error no such relation
  await deals.list({ with: { supplier: true } });
  // @ts-expect-error no such relation, next to one that exists
  await deals.list({ with: { company: true, sibling: true } });
  // @ts-expect-error the type of the field
  await deals.patch("d", { amount: "x" });
  // @ts-expect-error a missing field
  await companies.insert({ id: "c", name: "x" });

  const [review] = await reviews.list({ with: { person: true } });
  // @ts-expect-error the person may be closed to the reader
  void review!.person.name;

  // A table the file does not name yet, or a service: as before.
  await other.whatever.list({ anything: 1 });
}

describe("the types of the tables", () => {
  it("are read by tsc", () => {
    expectTypeOf(code).toBeFunction();
  });
});
