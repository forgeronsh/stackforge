import { action, domainError, z } from "@stackforge/sdk";

export const removeTeam = action(
  {
    name: "directory.removeTeam",
    description: "Remove a team that nobody is in.",
    access: "hr",
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string() }),
  },
  async ({ id }, { teams, people }) => {
    if ((await people.count({ teamId: id, gone: false })) > 0)
      throw domainError("CONFLICT", "Move the people of this team first.");
    await teams.delete(id);
    return { id };
  },
);
