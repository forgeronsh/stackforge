import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { replyTicket } from "./reply-ticket.action.ts";

test("a reply leaves a moment later, signed, and answers the customer", async () => {
  const { app } = await withTicket();
  app.clock.set("2027-01-04T09:30:00Z");
  await app.run(replyTicket, { ticket: 1, text: "It left this morning." });
  expect(app.outbox.email).toHaveLength(0);
  await app.clock.advance("1 minute");
  expect(app.outbox.email).toHaveLength(1);
  expect(app.outbox.email[0]).toMatchObject({
    to: "julien@transalp.test",
    content: {
      subject: "Re: Credit note for the return [#1]",
      text: "It left this morning.\n\nAda, Atelier Moreau",
      reply_to: { email: expect.stringMatching(/^r-/) },
    },
  });
  const { ticket, messages } = await app.run(getTicket, { ticket: 1 });
  expect(ticket).toMatchObject({ state: "waiting", replyDue: null, assigneeId: "p_ada" });
  expect(messages.at(-1)).toMatchObject({ waited: 30, onTime: true, first: true });
  expect(messages.at(-1)?.sentAt).not.toBeNull();
});

test("a reply can wait for tomorrow, and solve the ticket", async () => {
  const { app } = await withTicket();
  const sendAt = new Date("2027-01-05T08:00:00Z");
  await app.run(replyTicket, { ticket: 1, text: "Hello", sendAt, solve: true });
  expect((await app.run(getTicket, { ticket: 1 })).ticket.state).toBe("solved");
  await app.clock.advance("20 hours");
  expect(app.outbox.email).toHaveLength(0);
  await app.clock.advance("4 hours");
  expect(app.outbox.email).toHaveLength(1);
  await expect(app.run(replyTicket, { ticket: 1, text: "Hello", sendAt })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});

test("a reader does not answer, and a file must have arrived", async () => {
  const { app } = await withTicket();
  await expect(
    app.as({ profile: "reader", id: "p_bob" }).run(replyTicket, { ticket: 1, text: "Hi" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    app.run(replyTicket, {
      ticket: 1,
      text: "Here",
      files: [{ key: "files/fl_1/a.pdf", name: "a.pdf" }],
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});
