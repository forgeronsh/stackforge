import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { createIssue } from "../actions/create-issue.action.ts";
import { trashIssue } from "../actions/trash-issue.action.ts";
import { getIssue } from "./get-issue.query.ts";

test("an issue with its parent and its sub-issues in order", async () => {
  const { app, team, one } = await withIssues();
  const a = await app.run(createIssue, { teamId: team.id, title: "Call Zebra", parentId: "OPS-1" });
  const b = await app.run(createIssue, { teamId: team.id, title: "New rollers", parentId: one.id });
  const gone = await app.run(createIssue, { teamId: team.id, title: "Old", parentId: one.id });
  await app.run(trashIssue, { issue: gone.key });
  const got = await app.run(getIssue, { issue: "OPS-1" });
  expect(got.children.map((c) => c.id)).toEqual([a.id, b.id]);
  expect(got.parent).toBeNull();
  expect((await app.run(getIssue, { issue: a.key })).parent?.id).toBe(one.id);
});

test("an issue of a private team is hidden from those outside it", async () => {
  const { app, team } = await withIssues();
  await app.run(updateTeam, { teamId: team.id, private: true });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(getIssue, { issue: "OPS-1" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(app.run(getIssue, { issue: "OPS-99" })).rejects.toMatchObject({ code: "NOT_FOUND" });
});
