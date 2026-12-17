import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { scheduleCycles } from "../actions/schedule-cycles.action.ts";
import { listCycles } from "./list-cycles.query.ts";

test("no current cycle during a cooldown; private teams stay private", async () => {
  const { app, team } = await withTeam();
  await app.run(updateTeam, {
    teamId: team.id,
    settings: { cycles: { enabled: true, weeks: 1, cooldownWeeks: 1 } },
  });
  await app.run(scheduleCycles, { teamId: team.id });
  expect((await app.run(listCycles, { teamId: team.id })).currentId).not.toBeNull();
  app.clock.set("2027-01-05T09:00:00Z");
  expect((await app.run(listCycles, { teamId: team.id })).currentId).toBeNull();
  await app.run(updateTeam, { teamId: team.id, private: true });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(listCycles, { teamId: team.id }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
