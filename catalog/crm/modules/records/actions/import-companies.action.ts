import { action, z } from "@stackforge/sdk";

import { CustomChange } from "../../../shared/domain/custom.ts";
import { Company, CompanyFields, websiteOf } from "../domain/entities/company.entity.ts";
import type { CompanyRow } from "../domain/entities/company.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

const { shape } = CompanyFields;

export const importCompanies = action(
  {
    name: "records.importCompanies",
    description:
      "Add up to 200 companies at once, from a file for instance. A row with an id changes that company: empty values leave it as it is. Another row whose website the CRM already has changes that company too, unless it says apart: true: it is then added without its website. Rows that cannot be taken come back with the reason.",
    access: "write",
    input: z.object({
      rows: z
        .array(
          z.object({
            id: z.string().optional(),
            apart: z.boolean().default(false),
            name: z.string().max(200),
            website: z.string().max(200).nullable().default(null),
            what: shape.what.default(""),
            city: shape.city.default(""),
            type: shape.type.nullable().default(null),
            size: shape.size.default(null),
            custom: CustomChange.default({}),
          }),
        )
        .min(1)
        .max(200),
    }),
    output: z.object({
      created: z.int(),
      updated: z.int(),
      refused: z.array(z.object({ row: z.int(), reason: z.string() })),
    }),
  },
  async ({ rows }, ctx) => {
    const { companies, ids, person } = ctx;
    const ledger = ctx.ledger as Ledger;
    await ledger.mayManage();
    const sites = rows.flatMap((r) => websiteOf(r.website) ?? []);
    const known = (await companies.list({ where: { website: { in: sites } } })) as CompanyRow[];
    const bySite = new Map(known.map((c) => [c.website!, c.id]));
    const refused: { row: number; reason: string }[] = [];
    let created = 0;
    let updated = 0;
    for (const [i, { id: given, apart, custom, type, ...row }] of rows.entries()) {
      const site = websiteOf(row.website);
      const id = given ?? (apart || site === null ? undefined : bySite.get(site));
      if (id !== undefined) {
        const set = Object.fromEntries(
          Object.entries({ ...row, type }).filter(([, v]) => v !== null && v !== ""),
        );
        // The website of another company stays with it.
        delete set["website"];
        const free = site !== null && (bySite.get(site) ?? id) === id;
        await companies.patch(id, { ...set, ...(free ? { website: site } : {}), custom });
        if (free) bySite.set(site, id);
        updated += 1;
        continue;
      }
      const taken = site !== null && bySite.has(site);
      const next = Company.safeParse({
        ...row,
        id: ids.next("co"),
        website: taken ? null : site,
        type: type ?? "Prospect",
        ownerId: person.id,
        lastAt: null,
      });
      if (!next.success) {
        refused.push({ row: i, reason: row.name.trim() === "" ? "No name" : "Not a company" });
        continue;
      }
      await companies.insert({ ...next.data, custom });
      if (site !== null && !taken) bySite.set(site, next.data.id);
      created += 1;
    }
    ctx.audit.record("companies.imported", { created, updated, refused: refused.length });
    await ledger.changed();
    return { created, updated, refused };
  },
);
