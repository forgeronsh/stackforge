import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { createProject } from "../actions/create-project.action.ts";
import { getProject } from "./get-project.query.ts";

test("a project with nothing yet; an unknown one is not found", async () => {
  const { app, team } = await withTeam();
  const project = await app.run(createProject, { name: "Returns 2.0", teamIds: [team.id] });
  expect(await app.run(getProject, { projectId: project.id })).toEqual({
    project,
    milestones: [],
    updates: [],
  });
  await expect(app.run(getProject, { projectId: "pj_nope" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
