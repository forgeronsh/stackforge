import { expect, test } from "vitest";

import { Template } from "./template.entity.ts";

const template = Template.create({
  id: "tp_1",
  teamId: null,
  name: "Bug report",
  fields: { priority: 3, labelIds: ["lb_bug"], description: "Steps:\n1.", dueInDays: 7 },
  archivedAt: null,
});

test("a template fills in what the person did not type", () => {
  expect(template.fields).toMatchObject({ title: "", estimate: null, subIssues: [] });
  expect(
    Template.fill(template, { title: "Printer jams", priority: undefined, labelIds: [] }),
  ).toEqual({
    title: "Printer jams",
    description: "Steps:\n1.",
    priority: 3,
    estimate: null,
    assigneeId: null,
    labelIds: [],
    projectId: null,
  });
  expect(Template.fill(template, {}).title).toBe("Bug report");
});
