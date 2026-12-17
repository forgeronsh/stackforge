import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { scheduleCycles } from "./schedule-cycles.action.ts";
import { updateCycle } from "./update-cycle.action.ts";

test("a cycle takes a name and a goal until it completes", async () => {
  const { app, team } = await withTeam();
  await app.run(updateTeam, { teamId: team.id, settings: { cycles: { enabled: true } } });
  const [first] = (await app.run(scheduleCycles, { teamId: team.id })).created;
  const named = await app.run(updateCycle, {
    cycleId: first!.id,
    name: "Inventory",
    description: "Count both depots",
  });
  expect(named).toMatchObject({ name: "Inventory", description: "Count both depots" });
  app.clock.set("2027-01-12T09:00:00Z");
  await app.run(scheduleCycles, { teamId: team.id });
  await expect(app.run(updateCycle, { cycleId: first!.id, name: "Late" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
