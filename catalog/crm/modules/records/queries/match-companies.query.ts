import { query, z } from "@stackforge/sdk";

import { websiteOf, type CompanyRow } from "../domain/entities/company.entity.ts";

export const matchCompanies = query(
  {
    name: "records.matchCompanies",
    description:
      "Among companies about to be added, those that the CRM already has: the same website, or the same name in the same city. Each match gives its row in the list sent and the company found.",
    access: "read",
    input: z.object({
      rows: z
        .array(z.object({ name: z.string(), website: z.string().nullable(), city: z.string() }))
        .max(1000),
    }),
    output: z.array(
      z.object({
        row: z.int(),
        id: z.string(),
        name: z.string(),
        by: z.enum(["website", "name"]),
        value: z.string(),
      }),
    ),
  },
  async ({ rows }, { companies }) => {
    const sites = rows.flatMap((r) => websiteOf(r.website) ?? []);
    const names = rows.map((r) => r.name.trim());
    const known = (await companies.list({
      where: { OR: [{ website: { in: sites } }, { name: { in: names } }] },
      limit: 5000,
    })) as CompanyRow[];
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    return rows.flatMap((r, row) => {
      const site = websiteOf(r.website);
      const found = (company: CompanyRow, by: "website" | "name", value: string) => [
        { row, id: company.id, name: company.name, by, value },
      ];
      const bySite = site === null ? undefined : known.find((c) => c.website === site);
      if (bySite) return found(bySite, "website", site!);
      const byName = known.find((c) => same(c.name, r.name) && same(c.city, r.city));
      return byName ? found(byName, "name", byName.city) : [];
    });
  },
);
