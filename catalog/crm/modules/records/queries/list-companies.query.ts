import { query, z } from "@stackforge/sdk";

import { Filters } from "../../../shared/domain/filters.ts";
import { companiesWhere } from "../domain/conditions.ts";
import { CompanyLine } from "../domain/shapes.ts";
import type { Reader } from "../services/reader.service.ts";

export const listCompanies = query(
  {
    name: "records.companies",
    description:
      "The companies by name, or in the order asked, with the value of their open deals. Filters: owner, type, city, size; none is nobody. total counts all that match, open is the value of all their open deals, cities the most frequent ones.",
    access: "read",
    input: z.object({
      filters: Filters.default([]),
      sort: z.enum(["name", "type", "city", "lastAt"]).default("name"),
      dir: z.enum(["asc", "desc"]).default("asc"),
      limit: z.int().min(1).max(1000).default(100),
    }),
    output: z.object({
      rows: z.array(CompanyLine),
      total: z.int(),
      open: z.number(),
      cities: z.array(z.string()),
    }),
  },
  async ({ filters, sort, dir, limit }, ctx) => {
    const { companies, deals } = ctx;
    const where = companiesWhere(filters);
    const words = dir === "asc" ? "a-z" : "z-a";
    const stages = await (ctx.reader as Reader).stages();
    const open = { stageId: { in: stages.filter((s) => s.end === null).map((s) => s.id) } };
    const [rows, total, [all], cities] = await Promise.all([
      companies.list({
        where,
        orderBy: {
          [sort]: sort === "lastAt" ? dir : words,
          ...(sort === "name" ? {} : { name: "a-z" }),
          id: "asc",
        },
        limit,
      }),
      companies.count(where),
      deals.aggregate({ where: { ...open, company: where }, sum: ["value"] }),
      companies.aggregate({ by: ["city"], count: true, where: { city: { ne: "" } } }),
    ]);
    const sums = await deals.aggregate({
      by: ["companyId"],
      where: { ...open, companyId: { in: rows.map((c) => c.id) } },
      sum: ["value"],
    });
    const valueOf = new Map(sums.map((s) => [s.companyId as string, Number(s.sum.value)]));
    return {
      rows: rows.map((c) => ({ ...c, open: valueOf.get(c.id) ?? 0 })),
      total,
      open: Number(all?.sum.value ?? 0),
      cities: (cities as { city: string; count: number }[])
        .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city))
        .slice(0, 30)
        .map((c) => c.city),
    };
  },
);
