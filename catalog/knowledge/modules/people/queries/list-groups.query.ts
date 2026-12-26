import { query, z } from "@stackforge/sdk";

export const listGroups = query(
  {
    name: "people.groups",
    description:
      "The teams that access or a reading can be given to, as `team:<id>`, with how many people each has. `everyone` is always one more.",
    access: "read",
    input: z.object({}),
    output: z.array(z.object({ subject: z.string(), name: z.string(), members: z.number() })),
  },
  async (_input, { directory }) =>
    (await directory.teams()).map(({ id, name, members }) => ({
      subject: `team:${id}`,
      name,
      members,
    })),
);
