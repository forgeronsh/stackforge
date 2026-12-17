import { query, z } from "@stackforge/sdk";

import { Favorite, type FavoriteRow } from "../domain/entities/favorite.entity.ts";

export const listFavorites = query(
  {
    name: "views.favorites",
    description: "The person's favorites, in the order they set.",
    access: "read",
    input: z.object({}),
    output: z.array(Favorite),
  },
  async (_input, { db, person }) => {
    const rows = (await db
      .selectFrom("favorites")
      .selectAll()
      .where("personId", "=", person.id)
      .orderBy("sortOrder")
      .execute()) as FavoriteRow[];
    return rows;
  },
);
