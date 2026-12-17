import { action, z } from "@stackforge/sdk";

import { Cycle } from "../domain/entities/cycle.entity.ts";

export const updateCycle = action(
  {
    name: "planning.updateCycle",
    description: "Name a cycle or describe its goal; a completed cycle does not change.",
    access: "write",
    input: z.object({
      cycleId: z.string(),
      name: z.string().trim().max(60).nullable().optional(),
      description: z.string().max(2000).optional(),
    }),
    output: Cycle,
  },
  async ({ cycleId, ...changes }, { cycles, modules, authorize }) => {
    const cycle = await cycles.get(cycleId);
    authorize("team.file", await modules.teams.team(cycle.teamId));
    return cycles.update(Cycle.edit(cycle, changes));
  },
);
