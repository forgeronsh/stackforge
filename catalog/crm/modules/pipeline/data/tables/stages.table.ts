import { table } from "@stackforge/sdk";

import { Stage } from "../../domain/entities/stage.entity.ts";

export const stages = table("stages", {
  description: "The stages of the pipeline. Empty until someone changes the default ones.",
  row: Stage,
  trash: { days: 30 },
});
