import { query, z } from "@stackforge/sdk";

import type { TeamRow } from "../domain/entities/team.entity.ts";

/** Published to the other apps as `list-teams`: where `file-issue` can file. */
export const fileableTeams = query(
  {
    name: "teams.fileable",
    description:
      "The key and name of the teams the person can file an issue in, by name. Other apps call it through the bridge list-teams.",
    access: "read",
    input: z.object({}),
    output: z.array(z.object({ key: z.string(), name: z.string() })),
  },
  async (_input, { teams, person }) => {
    const all: TeamRow[] = await teams.list({ orderBy: { name: "a-z" } });
    return all
      .filter(
        (t) =>
          t.archivedAt === null &&
          (!t.private || t.memberIds.includes(person.id) || person.has("admin")),
      )
      .map(({ key, name }) => ({ key, name }));
  },
);
