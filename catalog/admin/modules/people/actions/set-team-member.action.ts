import { action, z } from "@stackforge/sdk";

export const setTeamMember = action(
  {
    name: "people.setTeamMember",
    description: "Puts a person in a team, or takes them out.",
    access: "admin",
    input: z.object({ team: z.string().min(1), person: z.string().min(1), member: z.boolean() }),
  },
  async ({ team, person, member }, { admin }) => {
    await admin.teams.setMember(team, person, member);
    return { team, person, member };
  },
);
