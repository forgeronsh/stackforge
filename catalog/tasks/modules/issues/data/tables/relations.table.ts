import { table } from "@stackforge/sdk";

import { Relation } from "../../domain/entities/relation.entity.ts";

export const relations = table("relations", {
  description: "Blocks, related and duplicate links between two issues.",
  row: Relation,
  indexes: [["fromId"], ["toId"]],
});
