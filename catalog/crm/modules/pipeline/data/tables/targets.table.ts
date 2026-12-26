import { table } from "@stackforge/sdk";

import { Target } from "../../domain/entities/target.entity.ts";

export const targets = table("targets", {
  description: "What the team wants to win, by quarter.",
  row: Target,
});
