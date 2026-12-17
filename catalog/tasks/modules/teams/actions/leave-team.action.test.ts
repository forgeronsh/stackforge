import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { joinTeam } from "./join-team.action.ts";
import { leaveTeam } from "./leave-team.action.ts";

test("a member leaves; the lead takes someone out", async () => {
  const { app, team } = await withTeam();
  const bob = app.as({ profile: "member", id: "p_bob" });
  await bob.run(joinTeam, { teamId: team.id });
  await app.run(joinTeam, { teamId: team.id, personId: "p_cy" });
  expect((await bob.run(leaveTeam, { teamId: team.id })).memberIds).toEqual(["p_ada", "p_cy"]);
  await expect(bob.run(leaveTeam, { teamId: team.id, personId: "p_cy" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const left = await app.run(leaveTeam, { teamId: team.id });
  expect(left).toMatchObject({ memberIds: ["p_cy"], leadId: null });
});
