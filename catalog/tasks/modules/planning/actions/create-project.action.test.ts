import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { createProject } from "./create-project.action.ts";

test("creates a project led by its creator, started when asked", async () => {
  const { app, team } = await withTeam();
  const project = await app.run(createProject, {
    name: "Lyon depot 2027",
    teamIds: [team.id],
    status: "started",
    targetDate: "2027-03-31",
  });
  expect(project).toMatchObject({
    leadId: "p_ada",
    memberIds: ["p_ada"],
    status: "started",
    startedAt: app.clock.now(),
    health: null,
  });
});

test("a project needs teams one can file into", async () => {
  const { app, team } = await withTeam();
  await app.run(updateTeam, { teamId: team.id, private: true });
  await expect(
    app
      .as({ profile: "member", id: "p_bob" })
      .run(createProject, { name: "X", teamIds: [team.id] }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(app.run(createProject, { name: "X", teamIds: [] })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});
