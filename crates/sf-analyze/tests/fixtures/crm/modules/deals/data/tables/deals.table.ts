import { one, table } from "@stackforge/sdk";
import { Deal } from "../../domain/entities/deal.entity";

export const deals = table("deals", {
  description: "Deals of the pipeline",
  row: Deal,
  indexes: [["companyId"], ["stage", "updatedAt"]],
  relations: { company: one("companies", { by: "companyId", onDelete: "cascade" }) },
  trash: { days: 30 },
  retain: { days: 3650, after: "updatedAt" },
});
