import { many, one, table } from "@stackforge/sdk";

import { Deal } from "../../domain/entities/deal.entity.ts";

export const deals = table("deals", {
  description: "The deals, open and closed.",
  row: Deal,
  indexes: [["stageId", "position"], ["companyId"], ["ownerId"], ["closedOn"]],
  relations: {
    company: one("companies", { by: "companyId", onDelete: "cascade" }),
    steps: many("steps", { by: "dealId" }),
  },
  trash: { days: 30 },
  search: { name: 10 },
  customFields: true,
});
