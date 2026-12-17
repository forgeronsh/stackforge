import { action, z } from "@stackforge/sdk";

import { Team } from "../domain/entities/team.entity.ts";

export const archiveTeam = action(
  {
    name: "teams.archive",
    description:
      "Archive a team: its issues stay readable, nobody files new ones. restore: true brings it back.",
    access: "admin",
    input: z.object({ teamId: z.string(), restore: z.boolean().default(false) }),
    output: Team,
    confirm: true,
  },
  async ({ teamId, restore }, { teams, clock, audit }) => {
    const team = await teams.get(teamId);
    const next = restore ? Team.restore(team) : Team.archive(team, clock.now());
    audit.record(restore ? "team.restored" : "team.archived", { teamId, key: team.key });
    return teams.update(next);
  },
);
