import { expect, test } from "vitest";

import { Notification, type NotificationRow } from "./notification.entity.ts";

const now = new Date("2027-01-04T09:00:00Z");
const notification: NotificationRow = Notification.create({
  id: "nf_1",
  personId: "p_bob",
  issueId: "is_1",
  key: "OPS-1",
  title: "Printer jams",
  kind: "assigned",
  actorId: "p_ada",
  text: "Ada assigned OPS-1 to you",
  at: now,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});

test("read, unread, archive and snooze", () => {
  const read = Notification.read(notification, now);
  expect(read.readAt).toEqual(now);
  expect(Notification.read(read, new Date()).readAt).toEqual(now);
  expect(Notification.unread(read).readAt).toBeNull();
  expect(Notification.archive(notification, now)).toMatchObject({ archivedAt: now, readAt: now });
  const later = new Date("2027-01-05T09:00:00Z");
  expect(Notification.snooze(read, later)).toMatchObject({ snoozedUntil: later, readAt: null });
});

test("a mention beats a comment, an assignment beats everything", () => {
  expect(Notification.outranks({ ...notification, kind: "commented" }, "mentioned")).toBe(false);
  expect(Notification.outranks(notification, "mentioned")).toBe(true);
});
