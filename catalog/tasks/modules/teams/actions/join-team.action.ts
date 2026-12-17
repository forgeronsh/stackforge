import { action, domainError, z } from "@stackforge/sdk";

import { Team } from "../domain/entities/team.entity.ts";

export const joinTeam = action(
  {
    name: "teams.join",
    description:
      "Join a team, or add someone to it (personId). Anyone joins a public team; adding someone else, or joining a private team, is for its lead and admins.",
    access: "write",
    input: z.object({ teamId: z.string(), personId: z.string().optional() }),
    output: Team,
  },
  async ({ teamId, personId }, { teams, authorize, person }) => {
    const team = await teams.get(teamId);
    const who = personId ?? person.id;
    if (who === person.id) authorize("team.join", team);
    else authorize("team.manage", team);
    if (team.archivedAt) throw domainError("CONFLICT", "The team is archived.");
    return teams.update(Team.join(team, who));
  },
);
