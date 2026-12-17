import { action, z } from "@stackforge/sdk";

import { Favorite, FavoriteKind, type FavoriteRow } from "../domain/entities/favorite.entity.ts";

export const pinFavorite = action(
  {
    name: "views.pin",
    description:
      "Pin something to the person's favorites (pinned: true, at the end, or after the favorite afterId) or unpin it (pinned: false). Pinning again moves it.",
    access: "write",
    input: z.object({
      kind: FavoriteKind,
      targetId: z.string().min(1),
      pinned: z.boolean().default(true),
      afterId: z.string().nullable().optional(),
    }),
    output: z.array(Favorite),
  },
  async ({ kind, targetId, pinned, afterId }, { favorites, person, db }) => {
    const id = `${person.id}:${kind}:${targetId}`;
    if (!pinned) {
      if (await favorites.find(id)) await favorites.delete(id);
    } else {
      const mine = (
        (await db
          .selectFrom("favorites")
          .selectAll()
          .where("personId", "=", person.id)
          .where("id", "!=", id)
          .orderBy("sortOrder")
          .execute()) as FavoriteRow[]
      ).map((row) => Favorite.create(row));
      const at = afterId === undefined ? mine.length - 1 : mine.findIndex((f) => f.id === afterId);
      const before = at >= 0 ? mine[at]!.sortOrder : null;
      const after = afterId === undefined ? null : (mine[at + 1]?.sortOrder ?? null);
      const draft = Favorite.create({ id, personId: person.id, kind, targetId, sortOrder: 0 });
      await favorites.save(Favorite.placeBetween(draft, before, after));
    }
    const rows = (await db
      .selectFrom("favorites")
      .selectAll()
      .where("personId", "=", person.id)
      .orderBy("sortOrder")
      .execute()) as FavoriteRow[];
    return rows;
  },
);
