import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { receiveMessage } from "./receive-message.action.ts";
import { snoozeTickets } from "./snooze-tickets.action.ts";

test("a snoozed ticket says until when, on the clock of the desk", async () => {
  const { app } = await withTicket();
  await app.run(snoozeTickets, { tickets: [1], until: new Date("2027-01-05T08:00:00Z") });
  const { ticket, messages } = await app.run(getTicket, { ticket: 1 });
  expect(ticket.state).toBe("snoozed");
  expect(messages.at(-1)?.text).toMatch(/^Snoozed until Tuesday,? 5 January at 09:00 by Ada/);
});

test("without a date it comes back when the customer writes", async () => {
  const { app } = await withTicket();
  await app.run(snoozeTickets, { tickets: [1], until: null });
  await app.clock.advance("3 days");
  expect((await app.run(getTicket, { ticket: 1 })).ticket.state).toBe("snoozed");
  await app.run(receiveMessage, { ticket: 1, text: "Hello?" });
  expect((await app.run(getTicket, { ticket: 1 })).ticket.state).toBe("open");
});
