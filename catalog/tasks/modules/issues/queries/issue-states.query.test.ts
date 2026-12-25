import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { getTeam } from "../../teams/queries/get-team.query.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { createIssue } from "../actions/create-issue.action.ts";
import { trashIssue } from "../actions/trash-issue.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { issueStates } from "./issue-states.query.ts";

test("states by id or key, each issue once, without the deleted and the unknown", async () => {
  const { app, team } = await withTeam();
  const { statuses } = await app.run(getTeam, { team: team.id });
  const open = await app.run(createIssue, { teamId: team.id, title: "Open" });
  const done = await app.run(createIssue, { teamId: team.id, title: "Done" });
  await app.run(updateIssue, {
    issue: done.id,
    statusId: statuses.find((s) => s.name === "Done")!.id,
  });
  const gone = await app.run(createIssue, { teamId: team.id, title: "Gone" });
  await app.run(trashIssue, { issue: gone.id });
  const issues = [open.id, open.key.toLowerCase(), done.key, gone.id, "OPS-99"];
  expect(await app.run(issueStates, { issues })).toEqual([
    { id: open.id, key: "OPS-1", title: "Open", status: "Backlog", closed: false },
    { id: done.id, key: "OPS-2", title: "Done", status: "Done", closed: true },
  ]);
});

test("the issues of a private team stay hidden", async () => {
  const { app, team } = await withTeam();
  const issue = await app.run(createIssue, { teamId: team.id, title: "Secret" });
  await app.run(updateTeam, { teamId: team.id, private: true });
  const bob = app.as({ profile: "member", id: "p_bob" });
  expect(await bob.run(issueStates, { issues: [issue.id] })).toEqual([]);
});
