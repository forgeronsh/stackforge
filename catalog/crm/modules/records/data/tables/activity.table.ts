import { one, table } from "@stackforge/sdk";

import { Entry } from "../../domain/entities/entry.entity.ts";

export const activity = table("activity", {
  description: "What was said and written, and what happened to the deals.",
  row: Entry,
  indexes: [["companyId", "at"], ["dealId", "at"], ["waiting"], ["mailId"]],
  relations: {
    company: one("companies", { by: "companyId", onDelete: "cascade" }),
    deal: one("deals", { by: "dealId", onDelete: "cascade" }),
  },
  trash: { days: 30 },
});
