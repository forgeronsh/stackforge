import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { createProject } from "../../planning/actions/create-project.action.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { bulkUpdateIssues } from "../actions/bulk-update-issues.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { projectsProgress } from "./projects-progress.query.ts";

test("every project at once, canceled issues and private teams left out", async () => {
  const { app, team } = await withIssues();
  const depot = await app.run(createProject, { name: "Depot", teamIds: [team.id] });
  await app.run(createProject, { name: "Empty", teamIds: [team.id] });
  for (const issue of ["OPS-1", "OPS-2", "OPS-3"])
    await app.run(updateIssue, { issue, projectId: depot.id });
  await app.run(bulkUpdateIssues, { issues: ["OPS-1"], family: "completed" });
  await app.run(bulkUpdateIssues, { issues: ["OPS-2"], family: "canceled" });
  expect(await app.run(projectsProgress, {})).toEqual({ [depot.id]: { total: 2, completed: 1 } });
  await app.run(updateTeam, { teamId: team.id, private: true });
  const bob = app.as({ profile: "member", id: "p_bob" });
  expect(await bob.run(projectsProgress, {})).toEqual({});
});
