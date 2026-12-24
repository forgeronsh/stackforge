import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { commentIssue } from "../actions/comment-issue.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { issueActivity } from "./issue-activity.query.ts";

test("history and comments, oldest first", async () => {
  const { app } = await withIssues();
  await app.clock.advance(60_000);
  await app.run(commentIssue, { issue: "OPS-1", body: "Seen at gate 3" });
  await app.clock.advance(60_000);
  await app.run(updateIssue, { issue: "OPS-1", priority: 1 });
  const activity = await app.run(issueActivity, { issue: "OPS-1" });
  expect(activity.map((a) => (a.type === "history" ? a.entry.kind : a.comment.body))).toEqual([
    "created",
    "Seen at gate 3",
    "updated",
  ]);
});
