import { action, domainError, z } from "@stackforge/sdk";

import { Team, type TeamRow } from "../domain/entities/team.entity.ts";

export const saveTeam = action(
  {
    name: "directory.saveTeam",
    description:
      "Create a team (no id), or change its name or the number of people needed each working day (minimum, null for none).",
    access: "hr",
    input: z.object({
      id: z.string().optional(),
      name: Team.shape.name.optional(),
      minimum: Team.shape.minimum.optional(),
    }),
    output: Team,
  },
  async ({ id, name, minimum }, { teams, ids }) => {
    const all: TeamRow[] = await teams.list();
    if (name !== undefined && all.some((t) => t.id !== id && same(t.name, name)))
      throw domainError("CONFLICT", `The team ${name} exists.`);
    if (id !== undefined)
      return teams.patch(id, {
        ...(name === undefined ? {} : { name }),
        ...(minimum === undefined ? {} : { minimum }),
      });
    if (name === undefined) throw domainError("CONFLICT", "A new team needs a name.");
    const position = Math.max(-1, ...all.map((t) => t.position)) + 1;
    return teams.insert({ id: ids.next("te"), name, minimum: minimum ?? null, position });
  },
);

const same = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" }) === 0;
