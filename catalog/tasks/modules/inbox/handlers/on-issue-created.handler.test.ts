import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { createIssue } from "../../issues/actions/create-issue.action.ts";
import { notifications } from "../data/tables/notifications.table.ts";

test("the assignee of a new issue hears of it, not whoever filed it for themselves", async () => {
  const { app, team } = await withTeam();
  await app.run(createIssue, { teamId: team.id, title: "Mine", assigneeId: "p_ada" });
  await app.run(createIssue, { teamId: team.id, title: "Bob's", assigneeId: "p_bob" });
  expect((await app.rows(notifications)).map((n) => [n.personId, n.key, n.kind])).toEqual([
    ["p_bob", "OPS-2", "assigned"],
  ]);
});
