import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { noteTicket } from "./note-ticket.action.ts";

test("a note stays in the team: no mail, the clock goes on, the person called in hears", async () => {
  const { app, ticket } = await withTicket();
  await app.run(noteTicket, { ticket: 1, text: "Bob, do you know?", mentionIds: ["p_bob"] });
  await app.clock.advance("1 minute");
  expect(app.outbox.email).toHaveLength(0);
  expect((await app.run(getTicket, { ticket: 1 })).ticket.replyDue).toEqual(ticket.replyDue);
  expect(app.outbox["in-app"]).toMatchObject([
    { to: "p_bob", content: { title: "Ada Martin calls you in on #1" } },
  ]);
});
