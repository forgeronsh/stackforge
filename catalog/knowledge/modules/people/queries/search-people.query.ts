import { query, z } from "@stackforge/sdk";

const PersonName = z.object({
  id: z.string(),
  /** Null until the person gives one: an id never reaches a page. */
  name: z.string().nullable(),
  avatar: z.string().nullable(),
});

export const searchPeople = query(
  {
    name: "people.search",
    description:
      "People of the Organization whose name starts with these words, 20 at most, and those whose ids are given.",
    access: "read",
    input: z.object({
      text: z.string().max(100).default(""),
      ids: z.array(z.string()).max(100).default([]),
    }),
    output: z.array(PersonName),
  },
  async ({ text, ids }, { directory }) => {
    const found = await directory.search(text, { limit: 20 });
    const known = new Set(found.map((p) => p.id));
    const more = [...new Set(ids)].filter((id) => !known.has(id));
    const named = more.length === 0 ? [] : await directory.get(more);
    return [...found, ...named].map(({ id, name, avatar }) => ({
      id,
      name: name === id ? null : name,
      avatar,
    }));
  },
);
