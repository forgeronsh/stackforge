import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { issueActivity } from "../queries/issue-activity.query.ts";
import { createIssue } from "./create-issue.action.ts";
import { declineIssue } from "./decline-issue.action.ts";

test("declining cancels the issue and leaves the reason as a comment", async () => {
  const { app, team } = await withTeam();
  await app.run(createIssue, { teamId: team.id, title: "Paint the office pink", triage: true });
  const declined = await app.run(declineIssue, { issue: "OPS-1", reason: "Not this year." });
  expect(declined).toMatchObject({ family: "canceled", canceledAt: app.clock.now() });
  const activity = await app.run(issueActivity, { issue: "OPS-1" });
  expect(activity.some((a) => a.type === "comment" && a.comment.body === "Not this year.")).toBe(
    true,
  );
  await expect(app.run(declineIssue, { issue: "OPS-1" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
