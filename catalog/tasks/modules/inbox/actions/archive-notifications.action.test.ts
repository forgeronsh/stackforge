import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { updateIssue } from "../../issues/actions/update-issue.action.ts";
import { listInbox } from "../queries/list-inbox.query.ts";
import { archiveNotifications } from "./archive-notifications.action.ts";
import { markRead } from "./mark-read.action.ts";

test("clears one line, or every line read", async () => {
  const { app } = await withIssues();
  for (const issue of ["OPS-1", "OPS-2", "OPS-3"])
    await app.run(updateIssue, { issue, assigneeId: "p_bob" });
  const bob = app.as({ profile: "member", id: "p_bob" });
  const { items } = await bob.run(listInbox, {});
  await bob.run(archiveNotifications, { ids: [items[0]!.id] });
  await bob.run(markRead, { ids: [items[1]!.id] });
  expect(await bob.run(archiveNotifications, { read: true })).toEqual({ archived: 1 });
  expect((await bob.run(listInbox, {})).items.map((n) => n.key)).toEqual(["OPS-1"]);
  expect((await bob.run(listInbox, { archived: true })).items).toHaveLength(2);
  await bob.run(archiveNotifications, { ids: [items[0]!.id], restore: true });
  expect((await bob.run(listInbox, {})).items).toHaveLength(2);
});
