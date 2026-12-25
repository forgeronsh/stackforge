import { query, z } from "@stackforge/sdk";

import { Team, type TeamRow } from "../domain/entities/team.entity.ts";

export const listTeams = query(
  {
    name: "teams.list",
    description:
      "The teams the person can see, by name; mine: true keeps the ones they are in, archived: true adds archived teams.",
    access: "read",
    input: z.object({ mine: z.boolean().default(false), archived: z.boolean().default(false) }),
    output: z.array(Team),
  },
  async ({ mine, archived }, { teams, caller }) => {
    const all: TeamRow[] = await teams.list({ orderBy: { name: "a-z" } });
    return all.filter(
      (team) =>
        (archived || team.archivedAt === null) &&
        (mine
          ? team.memberIds.includes(caller.id)
          : !team.private || team.memberIds.includes(caller.id) || caller.has("admin")),
    );
  },
);
