import { action, z } from "@stackforge/sdk";

import { Cycle } from "../domain/entities/cycle.entity.ts";

export const scheduleCycles = action(
  {
    name: "planning.scheduleCycles",
    description:
      "Bring a team's cycles in line with its settings now, instead of waiting for the hourly run: the ended ones complete (their open issues roll over) and the current and upcoming ones are created.",
    access: "write",
    input: z.object({ teamId: z.string() }),
    output: z.object({ completed: z.array(Cycle), created: z.array(Cycle) }),
    emits: ["cycle.completed"],
  },
  async ({ teamId }, { modules, calendar, authorize }) => {
    const team = await modules.teams.team(teamId);
    authorize("team.manage", team);
    return calendar.roll(team);
  },
);
