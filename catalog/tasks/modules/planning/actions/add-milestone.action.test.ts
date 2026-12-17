import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { getProject } from "../queries/get-project.query.ts";
import { addMilestone } from "./add-milestone.action.ts";
import { createProject } from "./create-project.action.ts";

test("milestones go at the end of their project", async () => {
  const { app, team } = await withTeam();
  const project = await app.run(createProject, { name: "Lyon depot 2027", teamIds: [team.id] });
  await app.run(addMilestone, { projectId: project.id, name: "Equipment" });
  await app.run(addMilestone, { projectId: project.id, name: "Opening", targetDate: "2027-03-01" });
  const { milestones } = await app.run(getProject, { projectId: project.id });
  expect(milestones.map((m) => [m.name, m.position, m.targetDate])).toEqual([
    ["Equipment", 0, null],
    ["Opening", 1, "2027-03-01"],
  ]);
});
