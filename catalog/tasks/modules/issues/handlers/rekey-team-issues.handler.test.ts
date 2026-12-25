import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { createIssue } from "../actions/create-issue.action.ts";
import { getIssue } from "../queries/get-issue.query.ts";

test("a team's new key renames its issues; old keys still open them", async () => {
  const { app, team, one } = await withIssues();
  await app.run(updateTeam, { teamId: team.id, key: "DEP" });
  expect((await app.run(getIssue, { issue: "DEP-1" })).issue.id).toBe(one.id);
  expect((await app.run(getIssue, { issue: "OPS-1" })).issue.key).toBe("DEP-1");
  expect((await app.run(createIssue, { teamId: team.id, title: "Next" })).key).toBe("DEP-4");
});
