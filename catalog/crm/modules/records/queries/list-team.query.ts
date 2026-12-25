import { query, z } from "@stackforge/sdk";

const Colleague = z.object({
  id: z.string(),
  name: z.string().nullable(),
  avatar: z.string().nullable(),
});

export const listTeam = query(
  {
    name: "records.team",
    description:
      "The colleagues who may own a deal or a company, by name: the first 50, plus those whose ids are given. A name is null until the person gives one.",
    access: "read",
    input: z.object({ ids: z.array(z.string()).max(500).default([]) }),
    output: z.array(Colleague),
  },
  async ({ ids }, { directory }) => {
    const found = await directory.search("", { limit: 50 });
    const known = new Set(found.map((p) => p.id));
    const missing = [...new Set(ids)].filter((id) => !known.has(id));
    const more = missing.length === 0 ? [] : await directory.get(missing);
    return (
      [...found, ...more]
        // The directory writes the id of someone who gave no name yet: it never reaches a page.
        .map(({ id, name, avatar }) => ({ id, name: name === id ? null : name, avatar }))
        .sort((a, b) => (a.name ?? "\uffff").localeCompare(b.name ?? "\uffff"))
    );
  },
);
