import { table } from "@stackforge/sdk";

import { Template } from "../../domain/entities/template.entity.ts";

export const templates = table("templates", {
  description: "Templates of issues, of one team or of every team, with their sub-issues.",
  row: Template,
  people: { fields: "mention" },
  indexes: [["teamId"]],
});
