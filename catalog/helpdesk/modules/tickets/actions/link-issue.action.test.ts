import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { linkIssue } from "./link-issue.action.ts";
import { openTicket } from "./open-ticket.action.ts";

test("tickets linked to the same issue show each other", async () => {
  const { app } = await withTicket();
  await app.run(openTicket, { email: "a@b.test", subject: "Two", text: "Hi", from: "customer" });
  await app.run(linkIssue, { tickets: [1, 2], issue: { key: "OPS-142", title: "Printer" } });
  const { ticket, sameIssue } = await app.run(getTicket, { ticket: 1 });
  expect(ticket.issue?.key).toBe("OPS-142");
  expect(sameIssue.map((t) => t.number)).toEqual([2]);
  await app.run(linkIssue, { tickets: [2], issue: null });
  expect((await app.run(getTicket, { ticket: 1 })).sameIssue).toEqual([]);
});
