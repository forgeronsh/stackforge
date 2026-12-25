import { csv, route, z } from "@stackforge/sdk";

import { Filters } from "../../../shared/domain/filters.ts";
import { companiesWhere } from "../domain/conditions.ts";
import type { Ledger } from "../services/ledger.service.ts";

const COLUMNS = {
  name: "Name",
  website: "Website",
  what: "What it does",
  city: "City",
  type: "Type",
  size: "Size",
  owner: "Owner",
  lastAt: "Last exchange",
};

export const exportCompanies = route(
  {
    name: "records.exportCompanies",
    description: "The companies of a view as a CSV file: filters is the JSON of its filters.",
    method: "GET",
    path: "/export/companies.csv",
    access: "read",
    input: z.object({ filters: z.string().max(20_000).default("[]") }),
  },
  async ({ input }, ctx) => {
    await (ctx.ledger as Ledger).mayManage();
    const { companies, directory } = ctx;
    const where = companiesWhere(Filters.parse(JSON.parse(input.filters)));
    const fields = await companies.fields.list();
    const owners = await companies.aggregate({ by: ["ownerId"], count: true, where });
    const ids = owners.flatMap((o) => (o.ownerId as string | null) ?? []);
    const people = ids.length === 0 ? [] : await directory.get(ids);
    const names = new Map(people.map((p) => [p.id, p.name]));
    async function* rows() {
      for await (const { custom, ownerId, lastAt, ...company } of companies.each({
        where,
        orderBy: { name: "a-z" },
      }))
        yield {
          ...company,
          owner: names.get(ownerId ?? "") ?? "",
          lastAt: lastAt?.toISOString().slice(0, 10) ?? "",
          ...Object.fromEntries(fields.map((f) => [f.id, custom[f.id] ?? ""])),
        };
    }
    return csv(rows(), {
      filename: "companies.csv",
      columns: { ...COLUMNS, ...Object.fromEntries(fields.map((f) => [f.id, f.label])) },
    });
  },
);
