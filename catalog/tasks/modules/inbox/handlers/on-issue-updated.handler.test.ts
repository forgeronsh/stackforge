import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { subscribeIssue } from "../../issues/actions/subscribe-issue.action.ts";
import { updateIssue } from "../../issues/actions/update-issue.action.ts";
import { getTeam } from "../../teams/queries/get-team.query.ts";
import { notifications } from "../data/tables/notifications.table.ts";

test("assignments, status changes and raised priorities reach the right people", async () => {
  const { app } = await withIssues();
  await app.as({ profile: "member", id: "p_cy" }).run(subscribeIssue, { issue: "OPS-1" });
  await app.run(updateIssue, { issue: "OPS-1", assigneeId: "p_bob" });
  await app.run(updateIssue, { issue: "OPS-1", assigneeId: "p_dan", priority: 1 });
  const { statuses } = await app.run(getTeam, { team: "OPS" });
  await app.run(updateIssue, {
    issue: "OPS-1",
    statusId: statuses.find((s) => s.name === "Done")!.id,
  });
  const rows = (await app.rows(notifications))
    .map((n) => [n.personId, n.kind, n.text])
    .sort((a, b) => String(a).localeCompare(String(b)));
  expect(rows).toEqual([
    ["p_bob", "assigned", "OPS-1 was assigned to you"],
    ["p_bob", "statusChanged", "OPS-1 changed status"],
    ["p_bob", "unassigned", "OPS-1 is no longer yours"],
    ["p_cy", "priorityRaised", "OPS-1 is now urgent"],
    ["p_cy", "statusChanged", "OPS-1 changed status"],
    ["p_dan", "assigned", "OPS-1 was assigned to you"],
    ["p_dan", "statusChanged", "OPS-1 changed status"],
  ]);
});
