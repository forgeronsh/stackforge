import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { updateIssue } from "../../issues/actions/update-issue.action.ts";
import { listInbox } from "../queries/list-inbox.query.ts";
import { markRead } from "./mark-read.action.ts";

test("marks one line or all as read, and back to unread", async () => {
  const { app } = await withIssues();
  await app.run(updateIssue, { issue: "OPS-1", assigneeId: "p_bob" });
  await app.run(updateIssue, { issue: "OPS-2", assigneeId: "p_bob" });
  const bob = app.as({ profile: "member", id: "p_bob" });
  const { items, unread } = await bob.run(listInbox, {});
  expect(unread).toBe(2);
  await bob.run(markRead, { ids: [items[0]!.id] });
  expect((await bob.run(listInbox, { unread: true })).items.map((n) => n.key)).toEqual(["OPS-1"]);
  expect(await bob.run(markRead, { all: true })).toEqual({ changed: 1 });
  expect((await bob.run(listInbox, {})).unread).toBe(0);
  await bob.run(markRead, { ids: [items[1]!.id], unread: true });
  expect((await bob.run(listInbox, {})).unread).toBe(1);
  expect(await app.run(markRead, { ids: [items[0]!.id] })).toEqual({ changed: 0 });
});
