import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { createIssue } from "./create-issue.action.ts";
import { acceptIssue } from "./accept-issue.action.ts";

test("accepting moves an issue out of triage, with an assignee and a priority", async () => {
  const { app, team } = await withTeam();
  await app.run(createIssue, { teamId: team.id, title: "Gate 2 door", triage: true });
  const accepted = await app.run(acceptIssue, { issue: "OPS-1", assigneeId: "p_bob", priority: 1 });
  expect(accepted).toMatchObject({
    statusId: team.defaultStatusId,
    family: "backlog",
    assigneeId: "p_bob",
    priority: 1,
  });
  await expect(app.run(acceptIssue, { issue: "OPS-1" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
