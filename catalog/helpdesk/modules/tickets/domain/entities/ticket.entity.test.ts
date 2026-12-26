import { expect, test } from "vitest";

import { Ticket, type TicketRow } from "./ticket.entity.ts";

const at = (hour: number) => new Date(Date.UTC(2027, 0, 4, hour));
const fresh: TicketRow = Ticket.create({
  id: "tk_1",
  number: 1,
  subject: "Credit note",
  inboxId: "in_1",
  contactId: "co_1",
  customerId: null,
  state: "open",
  assigneeId: null,
  priority: 0,
  labelIds: [],
  channel: "email",
  openedAt: at(9),
  lastAt: at(9),
  lastInAt: null,
  askedAt: null,
  replyDue: null,
  firstReplyAt: null,
  waitingSince: null,
  snoozedUntil: null,
  solvedAt: null,
  spam: false,
  mergedIntoId: null,
  issue: null,
  ruled: [],
  rev: 0,
});

test("a second message does not give more time to answer the first", () => {
  const once = Ticket.asked(fresh, at(9), at(13));
  const twice = Ticket.asked(once, at(12), at(16));
  expect(twice.askedAt).toEqual(at(9));
  expect(twice.replyDue).toEqual(at(13));
  expect(twice.lastInAt).toEqual(at(12));
});

test("an answer stops the clock, and the next question starts it again", () => {
  const answered = Ticket.answered(Ticket.asked(fresh, at(9), at(13)), at(10));
  expect(answered).toMatchObject({ state: "waiting", replyDue: null, firstReplyAt: at(10) });
  const again = Ticket.asked(answered, at(14), at(18));
  expect(again).toMatchObject({ state: "open", askedAt: at(14), replyDue: at(18) });
  expect(Ticket.answered(again, at(15)).firstReplyAt).toEqual(at(10));
});

test("a customer who writes opens a solved or snoozed ticket again", () => {
  const solved = Ticket.solve(fresh, at(10));
  expect(Ticket.asked(solved, at(11), at(12))).toMatchObject({ state: "open", solvedAt: null });
  const snoozed = Ticket.snooze(fresh, null, at(10));
  expect(Ticket.asked(snoozed, at(11), at(12)).state).toBe("open");
});

test("a snoozed ticket keeps the hour of its reply; it cannot be snoozed until yesterday", () => {
  const asked = Ticket.asked(fresh, at(9), at(13));
  expect(Ticket.snooze(asked, at(15), at(10)).replyDue).toEqual(at(13));
  expect(() => Ticket.snooze(asked, at(9), at(10))).toThrow(/to come/);
});

test("the wait of a customer is measured from their first question", () => {
  const hours = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 60_000;
  const asked = Ticket.asked(fresh, at(9), at(13));
  expect(Ticket.waited(asked, at(12), hours)).toEqual({ waited: 180, onTime: true, first: true });
  expect(Ticket.waited(asked, at(14), hours).onTime).toBe(false);
  expect(Ticket.waited(fresh, at(14), hours)).toEqual({ waited: null, onTime: null, first: false });
});

test("an answer called back puts the question where it was", () => {
  const answered = Ticket.answered(Ticket.asked(fresh, at(9), at(13)), at(10));
  expect(Ticket.unanswered(answered, at(13), true)).toMatchObject({
    state: "open",
    askedAt: at(9),
    replyDue: at(13),
    firstReplyAt: null,
  });
});

test("a merged ticket no longer changes", () => {
  const merged = Ticket.create({ ...fresh, state: "solved", mergedIntoId: "tk_2" });
  expect(() => Ticket.reopen(merged)).toThrow(/merged/);
});

test("a merge keeps the older question and opens a ticket that was waiting", () => {
  const waiting = Ticket.answered(Ticket.asked(fresh, at(9), at(13)), at(10));
  const other = Ticket.asked({ ...fresh, id: "tk_2", labelIds: ["lb_1"] }, at(11), at(15));
  expect(Ticket.absorb(waiting, other)).toMatchObject({
    state: "open",
    askedAt: at(11),
    replyDue: at(15),
    lastInAt: at(11),
    labelIds: ["lb_1"],
  });
  const older = Ticket.asked(fresh, at(9), at(13));
  expect(Ticket.absorb(other, older).replyDue).toEqual(at(13));
});
