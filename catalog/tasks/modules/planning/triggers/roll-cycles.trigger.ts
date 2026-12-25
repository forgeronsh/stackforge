import { on, trigger } from "@stackforge/sdk";

import type { TeamRow } from "../../teams/index.ts";

/**
 * Every hour, for each team: complete the cycles that ended (their open issues roll over to
 * the next one) and create the cycles the settings ask for. Each team is a durable step.
 */
export const rollCycles = trigger(
  {
    name: "roll-cycles",
    on: on.cron("5 * * * *", { timezone: "UTC" }),
    description: "Complete ended cycles and create the upcoming ones, team by team.",
  },
  async ({ step }, { modules, calendar, logger }) => {
    const teams: TeamRow[] = await step("teams", () => modules.teams.all());
    let completed = 0;
    for (const team of teams) {
      completed += await step(
        `team-${team.id}`,
        async () => (await calendar.roll(team)).completed.length,
      );
    }
    logger.info("cycles rolled", { teams: teams.length, completed });
  },
);
