import { many, table } from "@stackforge/sdk";

import { Company } from "../../domain/entities/company.entity.ts";

export const companies = table("companies", {
  description: "Every company the team knows: customers, prospects, suppliers, partners.",
  row: Company,
  unique: [["website"]],
  indexes: [["name"], ["ownerId"], ["type"]],
  relations: {
    people: many("people", { by: "companyId" }),
    deals: many("deals", { by: "companyId" }),
  },
  trash: { days: 30 },
  search: { name: 10, website: 4, city: 2, what: 2 },
  customFields: true,
});
