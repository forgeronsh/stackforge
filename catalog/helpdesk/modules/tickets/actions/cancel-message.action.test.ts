import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { cancelMessage } from "./cancel-message.action.ts";
import { replyTicket } from "./reply-ticket.action.ts";

test("a reply set for tomorrow is called back: the customer waits again, since their message", async () => {
  const { app, ticket } = await withTicket();
  await app.run(replyTicket, {
    ticket: 1,
    text: "Tomorrow",
    sendAt: new Date("2027-01-05T08:00:00Z"),
  });
  const messageId = (await app.run(getTicket, { ticket: 1 })).messages.at(-1)?.id ?? "";
  expect(await app.run(cancelMessage, { messageId })).toEqual({ text: "Tomorrow" });
  await app.clock.advance("2 days");
  expect(app.outbox.email).toHaveLength(0);
  expect((await app.run(getTicket, { ticket: 1 })).ticket).toMatchObject({
    state: "open",
    replyDue: ticket.replyDue,
    firstReplyAt: null,
  });
});

test("one that left cannot be called back", async () => {
  const { app } = await withTicket();
  await app.run(replyTicket, { ticket: 1, text: "Now" });
  await app.clock.advance("1 minute");
  const messageId = (await app.run(getTicket, { ticket: 1 })).messages.at(-1)?.id ?? "";
  await expect(app.run(cancelMessage, { messageId })).rejects.toMatchObject({ code: "CONFLICT" });
});
