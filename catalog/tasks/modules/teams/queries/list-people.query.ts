import { query, z } from "@stackforge/sdk";

const Person = z.object({
  id: z.string(),
  name: z.string().nullable(),
  avatar: z.string().nullable(),
});

export const listPeople = query(
  {
    name: "teams.people",
    description:
      "The people of the Organization by name, to show and choose assignees: the first 50, plus those whose ids are given (authors and assignees on screen). A name is null until the person gives one.",
    access: "read",
    input: z.object({ ids: z.array(z.string()).max(500).default([]) }),
    output: z.array(Person),
  },
  async ({ ids }, { directory }) => {
    const found = await directory.search("", { limit: 50 });
    const known = new Set(found.map((p) => p.id));
    const more = await directory.get([...new Set(ids)].filter((id) => !known.has(id)));
    return (
      [...found, ...more]
        // The directory writes the id of someone who gave no name yet: an id never reaches a page.
        .map(({ id, name, avatar }) => ({ id, name: name === id ? null : name, avatar }))
        .sort((a, b) => (a.name ?? "\uffff").localeCompare(b.name ?? "\uffff"))
    );
  },
);
