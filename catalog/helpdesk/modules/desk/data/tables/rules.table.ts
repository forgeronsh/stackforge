import { table } from "@stackforge/sdk";

import { Rule } from "../../domain/entities/rule.entity.ts";

export const rules = table("rules", {
  description: "What the desk does by itself when a ticket comes, waits or is late.",
  row: Rule,
  people: { steps: "mention" },
  trash: { days: 30 },
});
