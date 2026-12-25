import { query, z } from "@stackforge/sdk";

import { Filters } from "../../../shared/domain/filters.ts";
import { peopleWhere } from "../domain/conditions.ts";
import { Named, PersonLine } from "../domain/shapes.ts";

export const listPeople = query(
  {
    name: "records.people",
    description:
      "The people of the companies by name, or in the order asked. Filters: company, decides (yes, no). total counts all that match; companies are those with the most people.",
    access: "read",
    input: z.object({
      filters: Filters.default([]),
      sort: z.enum(["name", "role", "email", "lastAt"]).default("name"),
      dir: z.enum(["asc", "desc"]).default("asc"),
      limit: z.int().min(1).max(1000).default(100),
    }),
    output: z.object({ rows: z.array(PersonLine), total: z.int(), companies: z.array(Named) }),
  },
  async ({ filters, sort, dir, limit }, { people, companies }) => {
    const where = peopleWhere(filters);
    const words = dir === "asc" ? "a-z" : "z-a";
    const [rows, total, most] = await Promise.all([
      people.list({
        where,
        orderBy: {
          [sort]: sort === "lastAt" ? dir : words,
          ...(sort === "name" ? {} : { name: "a-z" }),
          id: "asc",
        },
        limit,
        with: { company: true },
      }),
      people.count(where),
      people.aggregate({ by: ["companyId"], count: true }),
    ]);
    const ids = most
      .sort((a, b) => b.count - a.count)
      .slice(0, 30)
      .map((c) => c.companyId as string);
    const named = await companies.list({ where: { id: { in: ids } }, orderBy: { name: "a-z" } });
    return {
      rows: rows.map(({ company, ...p }) => ({
        ...p,
        company: { id: p.companyId, name: company?.name ?? "" },
      })),
      total,
      companies: named.map(({ id, name }) => ({ id, name })),
    };
  },
);
