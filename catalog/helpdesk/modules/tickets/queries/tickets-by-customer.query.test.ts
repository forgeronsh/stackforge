import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { receiveMessage } from "../actions/receive-message.action.ts";
import { replyTicket } from "../actions/reply-ticket.action.ts";
import { ticketsByCustomer } from "./tickets-by-customer.query.ts";

test("says how many wait and how often the answer came in time", async () => {
  const { app, ticket } = await withTicket();
  const customerId = ticket.customerId ?? "";
  const row = async () => (await app.run(ticketsByCustomer, { customerId }))[0];
  expect(await row()).toMatchObject({ customerId, open: 1, total: 1, onTime: null });
  await app.run(replyTicket, { ticket: 1, text: "Soon" });
  await app.run(receiveMessage, { ticket: 1, text: "When?" });
  app.clock.set("2027-01-06T09:00:00Z");
  await app.run(replyTicket, { ticket: 1, text: "Now" });
  expect(await row()).toMatchObject({ open: 0, onTime: 0.5 });
});
