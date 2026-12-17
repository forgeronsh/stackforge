import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { bulkUpdateIssues } from "../actions/bulk-update-issues.action.ts";
import { relateIssues } from "../actions/relate-issues.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { today } from "./today.query.ts";

test("the day: my open issues by due date, what blocks them, and what I wait on", async () => {
  const { app } = await withIssues();
  await app.run(bulkUpdateIssues, { issues: ["OPS-1", "OPS-2", "OPS-3"], family: "unstarted" });
  await app.run(updateIssue, { issue: "OPS-1", assigneeId: "p_ada", dueDate: "2027-01-10" });
  await app.run(updateIssue, {
    issue: "OPS-2",
    assigneeId: "p_ada",
    dueDate: "2027-01-03",
    priority: 3,
  });
  await app.run(updateIssue, { issue: "OPS-3", assigneeId: "p_bob" });
  await app.run(relateIssues, { issue: "OPS-3", kind: "blocks", other: "OPS-1" });
  const day = await app.run(today, {});
  expect(day.mine.map((i) => [i.key, i.blockedBy])).toEqual([
    ["OPS-2", []],
    ["OPS-1", ["OPS-3"]],
  ]);
  expect(day.waiting.map((i) => i.key)).toEqual(["OPS-3"]);

  await app.run(bulkUpdateIssues, { issues: ["OPS-3"], family: "completed" });
  const later = await app.run(today, {});
  expect(later.mine.find((i) => i.key === "OPS-1")?.blockedBy).toEqual([]);
  expect(later.waiting).toEqual([]);
  expect((await app.as({ profile: "member", id: "p_bob" }).run(today, {})).mine).toEqual([]);
});
