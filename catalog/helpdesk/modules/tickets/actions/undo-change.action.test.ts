import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { replyTicket } from "./reply-ticket.action.ts";
import { solveTickets } from "./solve-tickets.action.ts";
import { undoChange } from "./undo-change.action.ts";
import { updateTickets } from "./update-tickets.action.ts";

test("undo calls a reply back before it leaves: nothing is sent", async () => {
  const { app, ticket } = await withTicket();
  const { change } = await app.run(replyTicket, { ticket: 1, text: "Oops" });
  await app.run(undoChange, { change });
  await app.clock.advance("1 hour");
  expect(app.outbox.email).toHaveLength(0);
  const got = await app.run(getTicket, { ticket: 1 });
  expect(got.ticket).toMatchObject({ state: "open", replyDue: ticket.replyDue, assigneeId: null });
  expect(got.messages).toHaveLength(1);
});

test("a reply that left stays, and a ticket changed since is left alone", async () => {
  const { app, bob } = await withTicket();
  const refused = (change: string, code: string) =>
    expect(app.run(undoChange, { change })).rejects.toMatchObject({ code });
  const reply = await app.run(replyTicket, { ticket: 1, text: "Hello" });
  await app.clock.advance("1 minute");
  await refused(reply.change, "CONFLICT");
  const solved = await app.run(solveTickets, { tickets: [1] });
  const theirs = await bob.run(updateTickets, { tickets: [1], priority: 1 });
  await refused(solved.change, "CONFLICT");
  await refused(theirs.change, "FORBIDDEN");
  expect((await app.run(getTicket, { ticket: 1 })).ticket.state).toBe("solved");
});
