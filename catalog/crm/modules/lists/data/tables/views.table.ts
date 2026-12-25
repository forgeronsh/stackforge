import { table } from "@stackforge/sdk";

import { SavedView } from "../../domain/entities/saved-view.entity.ts";

export const views = table("views", {
  description: "The saved views of the lists.",
  row: SavedView,
  indexes: [["ownerId"]],
});
