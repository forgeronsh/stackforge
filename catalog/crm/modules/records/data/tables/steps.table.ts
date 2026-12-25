import { one, table } from "@stackforge/sdk";

import { NextStep } from "../../domain/entities/next-step.entity.ts";

export const steps = table("steps", {
  description: "The next steps, done ones included.",
  row: NextStep,
  indexes: [["ownerId", "doneAt"], ["companyId"], ["dealId"], ["personId"]],
  relations: {
    company: one("companies", { by: "companyId", onDelete: "cascade" }),
    deal: one("deals", { by: "dealId", onDelete: "cascade" }),
    person: one("people", { by: "personId", onDelete: "cascade" }),
  },
  trash: { days: 30 },
});
