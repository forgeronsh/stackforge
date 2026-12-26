import { expect, test } from "vitest";

import { TicketLine } from "./ticket-line.vo.ts";

test("a line keeps what a list shows, and drops the rest of the ticket", () => {
  const line = TicketLine.parse({
    id: "tk_1",
    number: 1,
    subject: "Credit note",
    inboxId: "in_1",
    customerId: null,
    state: "open",
    assigneeId: null,
    priority: 0,
    labelIds: [],
    lastAt: new Date(0),
    replyDue: null,
    snoozedUntil: null,
    spam: false,
    issue: null,
    from: "Julien Arnaud",
    company: null,
    customerType: null,
    unread: true,
    ruled: ["ru_1"],
  });
  expect(line).not.toHaveProperty("ruled");
});
