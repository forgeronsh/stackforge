import { table } from "@stackforge/sdk";

import { Team } from "../../domain/entities/team.entity.ts";

export const teams = table("teams", {
  description: "The teams, archived ones included.",
  row: Team,
  people: { memberIds: "mention", leadId: "mention" },
  indexes: [["key"]],
});
