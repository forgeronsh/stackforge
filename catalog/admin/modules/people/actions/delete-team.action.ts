import { action, z } from "@stackforge/sdk";

export const deleteTeam = action(
  {
    name: "people.deleteTeam",
    description: "Deletes a team: its people stay, and lose the apps they opened through it.",
    access: "admin",
    input: z.object({ team: z.string().min(1) }),
  },
  async ({ team }, { admin }) => {
    await admin.teams.delete(team);
    return { team };
  },
);
