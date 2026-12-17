import { table } from "@stackforge/sdk";

import { View } from "../../domain/entities/view.entity.ts";

export const views = table("views", {
  description: "Saved views of issues, personal or shared with a team or everyone.",
  row: View,
  indexes: [["ownerId"], ["teamId"]],
});
