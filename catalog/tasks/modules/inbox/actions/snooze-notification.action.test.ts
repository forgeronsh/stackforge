import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { updateIssue } from "../../issues/actions/update-issue.action.ts";
import { listInbox } from "../queries/list-inbox.query.ts";
import { snoozeNotification } from "./snooze-notification.action.ts";

test("a snoozed line comes back unread on time, and only its owner snoozes it", async () => {
  const { app } = await withIssues();
  await app.run(updateIssue, { issue: "OPS-1", assigneeId: "p_bob" });
  const bob = app.as({ profile: "member", id: "p_bob" });
  const [line] = (await bob.run(listInbox, {})).items;
  await bob.run(snoozeNotification, { id: line!.id, until: new Date("2027-01-02T09:00:00Z") });
  expect((await bob.run(listInbox, {})).items).toEqual([]);
  await bob.run(snoozeNotification, { id: line!.id, until: null });
  expect((await bob.run(listInbox, {})).items).toHaveLength(1);
  await bob.run(snoozeNotification, { id: line!.id, until: new Date("2027-01-02T09:00:00Z") });
  app.clock.set("2027-01-02T09:00:00Z");
  expect((await bob.run(listInbox, {})).unread).toBe(1);
  await expect(
    app.run(snoozeNotification, { id: line!.id, until: new Date("2027-01-03T09:00:00Z") }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});
