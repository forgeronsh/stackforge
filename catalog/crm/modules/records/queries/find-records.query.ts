import { query, z } from "@stackforge/sdk";

import { DealLine, Named } from "../domain/shapes.ts";
import type { Reader } from "../services/reader.service.ts";

export const findRecords = query(
  {
    name: "records.find",
    description:
      "Search the deals, the companies and the people by what is typed: a name, a website, a city, an email. The best first, typing mistakes allowed; without text, the last ones changed.",
    access: "read",
    input: z.object({
      text: z.string().trim().max(100).default(""),
      limit: z.int().min(1).max(50).default(8),
    }),
    output: z.object({
      deals: z.array(DealLine.pick({ id: true, name: true, stageId: true, company: true })),
      companies: z.array(Named.extend({ city: z.string() })),
      people: z.array(Named.extend({ company: Named })),
    }),
  },
  async ({ text, limit }, ctx) => {
    const { deals, companies, people } = ctx;
    const recent = { orderBy: { updatedAt: "desc" }, limit } as const;
    const [dealIds, foundCompanies, foundPeople] = await Promise.all([
      text === ""
        ? deals.list(recent).then((rows) => rows.map((d) => d.id))
        : deals.search(text, { limit }).then((found) => found.map((f) => f.row.id)),
      text === ""
        ? companies.list(recent)
        : companies.search(text, { limit }).then((found) => found.map((f) => f.row)),
      text === ""
        ? people.list({ ...recent, with: { company: true } })
        : people
            .search(text, { limit, with: { company: true } })
            .then((found) => found.map((f) => f.row)),
    ]);
    const lines =
      dealIds.length === 0
        ? []
        : await (ctx.reader as Reader).deals({ where: { id: { in: dealIds } } });
    return {
      deals: dealIds.flatMap((id) => {
        const deal = lines.find((d) => d.id === id);
        return deal ? [{ id, name: deal.name, stageId: deal.stageId, company: deal.company }] : [];
      }),
      companies: foundCompanies.map(({ id, name, city }) => ({ id, name, city })),
      people: foundPeople.map(({ id, name, company, companyId }) => ({
        id,
        name,
        company: { id: companyId, name: company?.name ?? "" },
      })),
    };
  },
);
