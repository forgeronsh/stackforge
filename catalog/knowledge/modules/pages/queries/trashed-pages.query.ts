import { query, z } from "@stackforge/sdk";

export const trashedPages = query(
  {
    name: "pages.trashed",
    description:
      "The pages in the trash, the last deleted first. A page that left with the one above it is counted in `under`.",
    access: "read",
    input: z.object({}),
    output: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        spaceId: z.string().nullable(),
        deletedAt: z.date(),
        deletedBy: z.string().nullable(),
        under: z.int(),
      }),
    ),
  },
  async (_input, { pages }) => {
    const all = await pages.list({ trash: "only", orderBy: { position: "asc" }, limit: 5000 });
    // Those that left together share the same instant.
    const above = new Map(all.map((p) => [p.id, p]));
    const rootOf = (id: string): string => {
      const page = above.get(id)!;
      const parent = page.parentId === null ? undefined : above.get(page.parentId);
      return parent && parent.deletedAt?.getTime() === page.deletedAt?.getTime()
        ? rootOf(parent.id)
        : id;
    };
    const under = new Map<string, number>();
    for (const { id } of all) under.set(rootOf(id), (under.get(rootOf(id)) ?? -1) + 1);
    return all
      .filter((p) => under.has(p.id))
      .map(({ id, title, spaceId, deletedAt, deletedBy }) => ({
        ...{ id, title, spaceId, deletedBy },
        deletedAt: deletedAt!,
        under: under.get(id)!,
      }))
      .sort((a, b) => b.deletedAt.getTime() - a.deletedAt.getTime());
  },
);
