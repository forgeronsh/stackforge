import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { listInitiatives } from "../queries/list-initiatives.query.ts";
import { listProjects } from "../queries/list-projects.query.ts";
import { createProject } from "./create-project.action.ts";
import { saveInitiative } from "./save-initiative.action.ts";

test("an initiative gathers projects, and lets them go", async () => {
  const { app, team } = await withTeam();
  const a = await app.run(createProject, {
    name: "Lyon depot 2027",
    teamIds: [team.id],
    targetDate: "2027-06-30",
  });
  const b = await app.run(createProject, {
    name: "Carrier tender",
    teamIds: [team.id],
    targetDate: "2027-02-28",
  });
  const goal = await app.run(saveInitiative, {
    name: "Open the Lyon depot",
    projectIds: [a.id, b.id],
  });
  expect((await app.run(listProjects, { initiativeId: goal.id })).map((p) => p.name)).toEqual([
    "Carrier tender",
    "Lyon depot 2027",
  ]);
  await app.run(saveInitiative, { initiativeId: goal.id, status: "active", projectIds: [a.id] });
  expect((await app.run(listProjects, { initiativeId: goal.id })).map((p) => p.id)).toEqual([a.id]);
  expect((await app.run(listInitiatives, {}))[0]).toMatchObject({
    status: "active",
    ownerId: "p_ada",
  });
  await expect(
    app.run(saveInitiative, { name: "X", projectIds: ["pj_nope"] }),
  ).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
