import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { listProjects } from "../queries/list-projects.query.ts";
import { saveInitiative } from "./save-initiative.action.ts";
import { createProject } from "./create-project.action.ts";
import { updateProject } from "./update-project.action.ts";

test("changes, completes and archives a project", async () => {
  const { app, team } = await withTeam();
  const project = await app.run(createProject, { name: "Returns 2.0", teamIds: [team.id] });
  const done = await app.run(updateProject, {
    projectId: project.id,
    status: "completed",
    summary: "Faster refunds",
  });
  expect(done).toMatchObject({
    status: "completed",
    completedAt: app.clock.now(),
    summary: "Faster refunds",
  });
  await app.run(updateProject, { projectId: project.id, archive: true });
  expect(await app.run(listProjects, {})).toEqual([]);
  await expect(app.run(updateProject, { projectId: project.id, name: "X" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect(
    (await app.run(updateProject, { projectId: project.id, archive: false })).archivedAt,
  ).toBeNull();
});

test("moves a project under another initiative", async () => {
  const { app, team } = await withTeam();
  const project = await app.run(createProject, { name: "Returns 2.0", teamIds: [team.id] });
  const goal = await app.run(saveInitiative, { name: "Halve refund delays" });
  const moved = await app.run(updateProject, { projectId: project.id, initiativeIds: [goal.id] });
  expect(moved.initiativeIds).toEqual([goal.id]);
  await expect(
    app.run(updateProject, { projectId: project.id, initiativeIds: ["in_none"] }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const left = await app.run(updateProject, { projectId: project.id, initiativeIds: [] });
  expect(left.initiativeIds).toEqual([]);
});
