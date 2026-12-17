import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { commentIssue } from "../../issues/actions/comment-issue.action.ts";
import { subscribeIssue } from "../../issues/actions/subscribe-issue.action.ts";
import { notifications } from "../data/tables/notifications.table.ts";

test("mentioned people get a mention, followers a comment, the author nothing", async () => {
  const { app } = await withIssues();
  await app.as({ profile: "member", id: "p_bob" }).run(subscribeIssue, { issue: "OPS-1" });
  await app
    .as({ profile: "member", id: "p_cy" })
    .run(commentIssue, { issue: "OPS-1", body: "[Bob](person:p_bob) can you check?" });
  expect((await app.rows(notifications)).map((n) => [n.personId, n.kind])).toEqual([
    ["p_bob", "mentioned"],
    ["p_ada", "commented"],
  ]);
});
