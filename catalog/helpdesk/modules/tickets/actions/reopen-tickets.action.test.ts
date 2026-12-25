import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { reopenTickets } from "./reopen-tickets.action.ts";
import { solveTickets } from "./solve-tickets.action.ts";

test("a ticket reported as spam by mistake comes back to the queue", async () => {
  const { app } = await withTicket();
  await app.run(solveTickets, { tickets: [1], spam: true });
  await app.run(reopenTickets, { tickets: [1] });
  expect((await app.run(getTicket, { ticket: 1 })).ticket).toMatchObject({
    state: "open",
    spam: false,
    solvedAt: null,
  });
});
