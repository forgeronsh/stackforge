import { entity, z } from "@stackforge/sdk";

export const FavoriteKind = z.enum(["issue", "view", "project", "cycle", "initiative", "label"]);

/** Something a person pinned to the top of their sidebar, in the order they chose. */
const FavoriteSchema = z.object({
  id: z.string(),
  personId: z.string(),
  kind: FavoriteKind,
  targetId: z.string(),
  sortOrder: z.number(),
});

export type FavoriteRow = Readonly<z.output<typeof FavoriteSchema>>;

export const Favorite = entity("Favorite", FavoriteSchema, {
  /** Placed between two neighbours; at the end when there is none after it. */
  placeBetween(favorite, before: number | null, after: number | null): FavoriteRow {
    const sortOrder =
      before === null && after === null
        ? 0
        : after === null
          ? before! + 1024
          : before === null
            ? after - 1024
            : (before + after) / 2;
    return Object.freeze(FavoriteSchema.parse({ ...favorite, sortOrder }));
  },
});
