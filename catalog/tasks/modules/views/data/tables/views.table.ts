import { table } from "@stackforge/sdk";

import { View } from "../../domain/entities/view.entity.ts";

export const views = table("views", {
  description: "Saved views of issues, personal or shared with a team or everyone.",
  row: View,
  people: { ownerId: "mention", filter: "mention" },
  indexes: [["ownerId"], ["teamId"]],
});
