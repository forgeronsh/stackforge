import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { createTeam } from "../../teams/actions/create-team.action.ts";
import { createProject } from "../actions/create-project.action.ts";
import { listProjects } from "./list-projects.query.ts";

test("projects by target date, by team and by status", async () => {
  const { app, team } = await withTeam();
  const eng = await app.run(createTeam, { key: "ENG", name: "Engineering" });
  await app.run(createProject, { name: "Later", teamIds: [team.id] });
  await app.run(createProject, {
    name: "Soon",
    teamIds: [team.id, eng.id],
    targetDate: "2027-02-01",
    status: "started",
  });
  expect((await app.run(listProjects, {})).map((p) => p.name)).toEqual(["Soon", "Later"]);
  expect((await app.run(listProjects, { teamId: eng.id })).map((p) => p.name)).toEqual(["Soon"]);
  expect((await app.run(listProjects, { statuses: ["planned"] })).map((p) => p.name)).toEqual([
    "Later",
  ]);
});
