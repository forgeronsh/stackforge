import { query, z } from "@stackforge/sdk";

import { Cycle, type CycleRow } from "../domain/entities/cycle.entity.ts";

export const listCycles = query(
  {
    name: "planning.cycles",
    description:
      "The cycles of a team, newest first, with which one runs now: completed ones, the current one (or the one in cooldown) and the upcoming ones.",
    access: "read",
    input: z.object({ teamId: z.string(), limit: z.int().min(1).max(100).default(20) }),
    output: z.object({ cycles: z.array(Cycle), currentId: z.string().nullable() }),
  },
  async ({ teamId, limit }, { cycles, modules, clock, authorize }) => {
    authorize("team.read", await modules.teams.team(teamId));
    const now = clock.now();
    const all: CycleRow[] = await cycles.list({ where: { teamId } });
    const sorted = all.sort((a, b) => b.number - a.number);
    const current = sorted.find((c) => Cycle.isCurrent(c, now));
    return { cycles: sorted.slice(0, limit), currentId: current?.id ?? null };
  },
);
