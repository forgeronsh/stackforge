import { table } from "@stackforge/sdk";

import { Label } from "../../domain/entities/label.entity.ts";

export const labels = table("labels", {
  description: "Labels and label groups, of one team or of the whole app.",
  row: Label,
  indexes: [["teamId"]],
});
