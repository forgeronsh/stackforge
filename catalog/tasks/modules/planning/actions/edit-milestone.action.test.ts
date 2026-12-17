import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { updateIssue } from "../../issues/actions/update-issue.action.ts";
import { getIssue } from "../../issues/queries/get-issue.query.ts";
import { addMilestone } from "./add-milestone.action.ts";
import { createProject } from "./create-project.action.ts";
import { editMilestone } from "./edit-milestone.action.ts";

test("a deleted milestone leaves its issues in the project", async () => {
  const { app, team } = await withIssues();
  const project = await app.run(createProject, { name: "Lyon depot 2027", teamIds: [team.id] });
  const m = await app.run(addMilestone, { projectId: project.id, name: "Equipment" });
  expect((await app.run(editMilestone, { milestoneId: m.id, name: "Tools" })).name).toBe("Tools");
  await app.run(updateIssue, { issue: "OPS-1", projectId: project.id, milestoneId: m.id });
  await app.run(editMilestone, { milestoneId: m.id, delete: true });
  const { issue } = await app.run(getIssue, { issue: "OPS-1" });
  expect(issue).toMatchObject({ projectId: project.id, milestoneId: null });
});
