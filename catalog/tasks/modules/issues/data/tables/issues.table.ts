import { table } from "@stackforge/sdk";

import { Issue } from "../../domain/entities/issue.entity.ts";

export const issues = table("issues", {
  description: "The issues of every team, archived and trashed ones included.",
  row: Issue,
  people: { assigneeId: "mention", creatorId: "mention", subscriberIds: "mention" },
  indexes: [
    ["teamId", "family"],
    ["teamId", "number"],
    ["assigneeId"],
    ["parentId"],
    ["projectId"],
    ["cycleId"],
  ],
  search: { title: 5, description: 1 },
});
