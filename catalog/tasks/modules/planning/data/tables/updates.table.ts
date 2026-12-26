import { table } from "@stackforge/sdk";

import { ProjectUpdate } from "../../domain/entities/project-update.entity.ts";

export const updates = table("updates", {
  description: "Written updates on projects, with their health.",
  row: ProjectUpdate,
  people: { authorId: "mention" },
  indexes: [["projectId"]],
});
