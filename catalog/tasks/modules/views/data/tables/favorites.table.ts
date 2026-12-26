import { table } from "@stackforge/sdk";

import { Favorite } from "../../domain/entities/favorite.entity.ts";

export const favorites = table("favorites", {
  description: "What each person pinned to their sidebar: issues, views, projects, cycles.",
  row: Favorite,
  people: { personId: "about" },
  indexes: [["personId", "sortOrder"]],
});
