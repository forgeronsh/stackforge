import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { createTeam } from "../../teams/actions/create-team.action.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { cycles } from "../data/tables/cycles.table.ts";
import { rollCycles } from "./roll-cycles.trigger.ts";

test("every hour, every team with cycles keeps its calendar", async () => {
  const { app, team } = await withTeam();
  await app.run(createTeam, { key: "ENG", name: "Engineering" });
  await app.run(updateTeam, {
    teamId: team.id,
    settings: { cycles: { enabled: true, upcoming: 1 } },
  });
  await app.runJob(rollCycles);
  expect(await app.rows(cycles)).toHaveLength(2);
  app.clock.set("2027-01-12T09:00:00Z");
  await app.runJob(rollCycles);
  const rows = await app.rows(cycles);
  expect(rows.map((c) => [c.number, c.completedAt !== null])).toEqual([
    [1, true],
    [2, false],
    [3, false],
  ]);
});
