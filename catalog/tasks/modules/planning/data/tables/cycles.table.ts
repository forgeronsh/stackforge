import { table } from "@stackforge/sdk";

import { Cycle } from "../../domain/entities/cycle.entity.ts";

export const cycles = table("cycles", {
  description: "Cycles of each team, past, current and upcoming.",
  row: Cycle,
  indexes: [["teamId", "number"]],
});
