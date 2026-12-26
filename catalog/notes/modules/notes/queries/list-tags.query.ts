import { query, z } from "@stackforge/sdk";

export const listTags = query(
  {
    name: "notes.tags",
    description: "The tags of the notes the caller can read, the most used first.",
    access: "read",
    input: z.object({}),
    output: z.array(z.object({ tag: z.string(), count: z.int() })),
  },
  async (_input, { db, caller }) => {
    const rows = await db
      .selectFrom("notes")
      .select("tags")
      .where("trashedAt", "is", null)
      .where((eb) => eb.or([eb("visibility", "=", "team"), eb("authorId", "=", caller.id)]))
      .execute();
    const counts = new Map<string, number>();
    for (const { tags } of rows) {
      for (const tag of JSON.parse(String(tags)) as string[])
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  },
);
