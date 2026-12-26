import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { saveLabel } from "../../desk/actions/save-label.action.ts";
import { replyTicket } from "../actions/reply-ticket.action.ts";
import { updateTickets } from "../actions/update-tickets.action.ts";
import { reportTickets } from "./report-tickets.query.ts";

test("today is the last day of the period, on the clock of the desk", async () => {
  const { app } = await withTicket();
  const label = await app.run(saveLabel, { name: "Returns" });
  await app.run(updateTickets, { tickets: [1], labelIds: [label.id] });
  app.clock.set("2027-01-04T10:30:00Z");
  await app.run(replyTicket, { ticket: 1, text: "Yes", solve: true });
  const report = await app.run(reportTickets, { days: 7 });
  expect(report.now).toEqual({ opened: 1, solved: 1, firstReply: 90, onTime: 100 });
  expect(report.days).toHaveLength(7);
  expect(report.days.at(-1)).toMatchObject({
    at: new Date("2027-01-03T23:00:00Z"),
    now: { opened: 1 },
  });
  expect(report.labels).toEqual([{ labelId: label.id, count: 1 }]);
  expect(report.people).toEqual([{ personId: "p_ada", replies: 1, onTime: 100 }]);
});
