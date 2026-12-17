import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { joinTeam } from "./join-team.action.ts";
import { updateTeam } from "./update-team.action.ts";

test("anyone joins a public team; adding someone else is for the lead", async () => {
  const { app, team } = await withTeam();
  const bob = app.as({ profile: "member", id: "p_bob" });
  expect((await bob.run(joinTeam, { teamId: team.id })).memberIds).toEqual(["p_ada", "p_bob"]);
  await expect(bob.run(joinTeam, { teamId: team.id, personId: "p_cy" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect((await app.run(joinTeam, { teamId: team.id, personId: "p_cy" })).memberIds).toEqual([
    "p_ada",
    "p_bob",
    "p_cy",
  ]);
});

test("a private team takes new members from its lead only", async () => {
  const { app, team } = await withTeam();
  await app.run(updateTeam, { teamId: team.id, private: true });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(joinTeam, { teamId: team.id }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
