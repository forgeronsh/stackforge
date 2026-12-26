import { table } from "@stackforge/sdk";

import { Label } from "../../domain/entities/label.entity.ts";

export const labels = table("labels", {
  description: "The labels a ticket can carry.",
  row: Label,
});
