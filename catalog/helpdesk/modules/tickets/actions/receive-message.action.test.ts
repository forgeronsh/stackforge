import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { receiveMessage } from "./receive-message.action.ts";
import { replyTicket } from "./reply-ticket.action.ts";

test("an answer of the customer opens the ticket again and tells its assignee", async () => {
  const { app, bob } = await withTicket();
  await bob.run(replyTicket, { ticket: 1, text: "Yes.", solve: true });
  app.clock.set("2027-01-04T12:00:00Z");
  await app.run(receiveMessage, { ticket: "#1", text: "I do not see it." });
  const { ticket, messages } = await app.run(getTicket, { ticket: 1 });
  expect(ticket).toMatchObject({
    state: "open",
    solvedAt: null,
    replyDue: new Date("2027-01-04T16:00:00Z"),
  });
  expect(messages.at(-1)).toMatchObject({ kind: "in", text: "I do not see it." });
  expect(app.outbox["in-app"].at(-1)).toMatchObject({
    to: "p_bob",
    content: { title: "Julien Arnaud wrote back on #1", link: "/all/1" },
  });
});
