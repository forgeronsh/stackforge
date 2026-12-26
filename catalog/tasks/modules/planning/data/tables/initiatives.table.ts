import { table } from "@stackforge/sdk";

import { Initiative } from "../../domain/entities/initiative.entity.ts";

export const initiatives = table("initiatives", {
  description: "Company goals that gather projects.",
  row: Initiative,
  people: { ownerId: "mention" },
  indexes: [],
});
