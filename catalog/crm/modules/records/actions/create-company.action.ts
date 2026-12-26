import { action } from "@stackforge/sdk";

import { Company, CompanyFields, websiteOf } from "../domain/entities/company.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

const { shape } = CompanyFields;

export const createCompany = action(
  {
    name: "records.createCompany",
    description:
      "Add a company: its name, its website (no two companies share one), what it does, its city, its type (Customer, Prospect, Supplier, Partner), its size and its owner, who is you unless said.",
    access: "write",
    input: CompanyFields.pick({ name: true }).extend({
      website: shape.website.default(null),
      what: shape.what.default(""),
      city: shape.city.default(""),
      type: shape.type.default("Prospect"),
      size: shape.size.default(null),
      ownerId: shape.ownerId.optional(),
    }),
    output: Company,
    cliArgs: ["name"],
  },
  async ({ ownerId, ...input }, ctx) => {
    const { companies, ids, person } = ctx;
    await (ctx.ledger as Ledger).changed();
    return companies.insert(
      Company.create({
        ...input,
        id: ids.next("co"),
        website: websiteOf(input.website),
        ownerId: ownerId === undefined ? person.id : ownerId,
        lastAt: null,
      }),
    );
  },
);
