import { table } from "@stackforge/sdk";

import { Milestone } from "../../domain/entities/milestone.entity.ts";

export const milestones = table("milestones", {
  description: "Milestones of projects.",
  row: Milestone,
  indexes: [["projectId"]],
});
