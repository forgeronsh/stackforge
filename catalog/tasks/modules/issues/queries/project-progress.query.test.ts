import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { addMilestone } from "../../planning/actions/add-milestone.action.ts";
import { createProject } from "../../planning/actions/create-project.action.ts";
import { createTeam } from "../../teams/actions/create-team.action.ts";
import { bulkUpdateIssues } from "../actions/bulk-update-issues.action.ts";
import { createIssue } from "../actions/create-issue.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { projectProgress } from "./project-progress.query.ts";

test("progress of a project, overall and per milestone", async () => {
  const { app, team } = await withIssues();
  const project = await app.run(createProject, { name: "Lyon depot 2027", teamIds: [team.id] });
  const m = await app.run(addMilestone, { projectId: project.id, name: "Equipment" });
  await app.run(updateIssue, { issue: "OPS-1", projectId: project.id, milestoneId: m.id });
  await app.run(updateIssue, { issue: "OPS-2", projectId: project.id });
  await app.run(createIssue, {
    teamId: team.id,
    title: "Signs",
    projectId: project.id,
    milestoneId: m.id,
  });
  await app.run(bulkUpdateIssues, { issues: ["OPS-1"], family: "completed" });
  await app.run(bulkUpdateIssues, { issues: ["OPS-2"], family: "canceled" });
  expect(await app.run(projectProgress, { projectId: project.id })).toEqual({
    total: 2,
    started: 0,
    completed: 1,
    percent: 50,
    milestones: { [m.id]: { total: 2, started: 0, completed: 1, percent: 50 } },
  });
});

test("an issue joins a project of its team, and a milestone of its project", async () => {
  const { app, team } = await withIssues();
  const eng = await app.run(createTeam, { key: "ENG", name: "Engineering" });
  const other = await app.run(createProject, { name: "App", teamIds: [eng.id] });
  await expect(app.run(updateIssue, { issue: "OPS-1", projectId: other.id })).rejects.toMatchObject(
    {
      code: "CONFLICT",
    },
  );
  const mine = await app.run(createProject, { name: "Depot", teamIds: [team.id] });
  const m = await app.run(addMilestone, { projectId: other.id, name: "Beta" });
  await expect(
    app.run(updateIssue, { issue: "OPS-1", projectId: mine.id, milestoneId: m.id }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});
