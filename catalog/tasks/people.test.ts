import { expect, test } from "vitest";

import { notifications } from "./modules/inbox/data/tables/notifications.table.ts";
import { commentIssue } from "./modules/issues/actions/comment-issue.action.ts";
import { updateIssue } from "./modules/issues/actions/update-issue.action.ts";
import { comments } from "./modules/issues/data/tables/comments.table.ts";
import { issues } from "./modules/issues/data/tables/issues.table.ts";
import { getIssue } from "./modules/issues/queries/get-issue.query.ts";
import { issueActivity } from "./modules/issues/queries/issue-activity.query.ts";
import { withIssues } from "./test-app.ts";

test("a person erased leaves the issues of the team, under the name of a former member", async () => {
  const { app } = await withIssues();
  const bob = app.as({ profile: "member", id: "p_bob" });
  await app.run(updateIssue, { issue: "OPS-1", assigneeId: "p_bob" });
  await bob.run(commentIssue, { issue: "OPS-1", body: "On it" });
  await app.run(commentIssue, { issue: "OPS-1", body: "Thanks" });
  expect((await app.rows(notifications)).some((n) => n.personId === "p_bob")).toBe(true);

  const report = await app.people.erase("p_bob");
  expect(report.deleted).toEqual({ notifications: expect.any(Number) });
  expect(report.kept).toEqual({});
  for (const rows of [
    await app.rows(notifications),
    await app.rows(issues),
    await app.rows(comments),
  ])
    expect(JSON.stringify(rows)).not.toContain("p_bob");

  const { issue } = await app.run(getIssue, { issue: "OPS-1" });
  expect(issue).toMatchObject({ assigneeId: "per_former" });
  expect(issue.subscriberIds).toContain("per_former");
  expect(JSON.stringify(await app.run(issueActivity, { issue: "OPS-1" }))).not.toContain("p_bob");
});
