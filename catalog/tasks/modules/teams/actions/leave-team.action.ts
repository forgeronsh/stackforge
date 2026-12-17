import { action, z } from "@stackforge/sdk";

import { Team } from "../domain/entities/team.entity.ts";

export const leaveTeam = action(
  {
    name: "teams.leave",
    description:
      "Leave a team, or take someone out of it (personId, for its lead and admins). The issues of the person stay where they are.",
    access: "write",
    input: z.object({ teamId: z.string(), personId: z.string().optional() }),
    output: Team,
  },
  async ({ teamId, personId }, { teams, authorize, person }) => {
    const team = await teams.get(teamId);
    const who = personId ?? person.id;
    if (who === person.id) authorize("team.read", team);
    else authorize("team.manage", team);
    return teams.update(Team.leave(team, who));
  },
);
