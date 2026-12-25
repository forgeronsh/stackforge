import { table } from "@stackforge/sdk";

import { Project } from "../../domain/entities/project.entity.ts";

export const projects = table("projects", {
  description: "Projects, across teams.",
  row: Project,
  people: { leadId: "mention", memberIds: "mention" },
  indexes: [],
});
