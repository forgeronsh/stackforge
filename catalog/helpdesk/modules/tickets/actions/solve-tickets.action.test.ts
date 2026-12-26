import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { solveTickets } from "./solve-tickets.action.ts";

test("a solved ticket no longer waits for a reply; spam is marked", async () => {
  const { app } = await withTicket();
  await app.run(solveTickets, { tickets: [1] });
  expect((await app.run(getTicket, { ticket: 1 })).ticket).toMatchObject({
    state: "solved",
    replyDue: null,
    spam: false,
  });
  await app.run(solveTickets, { tickets: [1], spam: true });
  expect((await app.run(getTicket, { ticket: 1 })).ticket.spam).toBe(true);
});
