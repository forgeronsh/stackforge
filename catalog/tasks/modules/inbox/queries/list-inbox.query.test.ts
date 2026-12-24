import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { updateIssue } from "../../issues/actions/update-issue.action.ts";
import { listInbox } from "./list-inbox.query.ts";

test("each person sees their own inbox, newest first", async () => {
  const { app } = await withIssues();
  await app.run(updateIssue, { issue: "OPS-1", assigneeId: "p_bob" });
  await app.clock.advance(1000);
  await app.run(updateIssue, { issue: "OPS-2", assigneeId: "p_bob" });
  await app.run(updateIssue, { issue: "OPS-3", assigneeId: "p_cy" });
  const bob = await app.as({ profile: "viewer", id: "p_bob" }).run(listInbox, {});
  expect(bob.items.map((n) => n.key)).toEqual(["OPS-2", "OPS-1"]);
  expect(bob.unread).toBe(2);
  expect((await app.run(listInbox, {})).items).toEqual([]);
});
