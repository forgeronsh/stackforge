import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { listIssues } from "../queries/list-issues.query.ts";
import { listTemplates } from "../queries/list-templates.query.ts";
import { createIssue } from "./create-issue.action.ts";
import { saveTemplate } from "./save-template.action.ts";

test("a template files an issue with its fields and sub-issues", async () => {
  const { app, team } = await withTeam();
  const onboarding = await app.run(saveTemplate, {
    name: "New hire setup",
    teamId: team.id,
    fields: {
      priority: 2,
      dueInDays: 5,
      subIssues: [{ title: "Order a laptop" }, { title: "Create accounts", assigneeId: "p_bob" }],
    },
  });
  const issue = await app.run(createIssue, {
    teamId: team.id,
    templateId: onboarding.id,
    title: "Setup for Chloé",
  });
  expect(issue).toMatchObject({ title: "Setup for Chloé", priority: 2, dueDate: "2027-01-06" });
  const subs = await app.run(listIssues, { parentId: issue.id });
  expect(subs.map((i) => [i.title, i.assigneeId])).toEqual([
    ["Order a laptop", null],
    ["Create accounts", "p_bob"],
  ]);
  expect((await app.run(listTemplates, { teamId: team.id })).templates.map((t) => t.name)).toEqual([
    "New hire setup",
  ]);
});

test("a template for every team needs an admin; an archived one files nothing", async () => {
  const { app, team } = await withTeam();
  const bob = app.as({ profile: "member", id: "p_bob" });
  await expect(bob.run(saveTemplate, { name: "Bug", teamId: null })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const bug = await app.run(saveTemplate, { name: "Bug", teamId: null, fields: { priority: 3 } });
  expect((await app.run(createIssue, { teamId: team.id, templateId: bug.id })).title).toBe("Bug");
  await app.run(saveTemplate, { templateId: bug.id, archive: true });
  await expect(app.run(createIssue, { teamId: team.id, templateId: bug.id })).rejects.toMatchObject(
    { code: "INVALID_INPUT" },
  );
});
