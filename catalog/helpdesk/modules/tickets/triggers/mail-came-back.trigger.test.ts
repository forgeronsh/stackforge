import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { replyTicket } from "../actions/reply-ticket.action.ts";
import { getTicket } from "../queries/get-ticket.query.ts";

test("a reply that did not arrive opens the ticket again, with the reason", async () => {
  const { app } = await withTicket();
  await app.run(replyTicket, { ticket: 1, text: "Hello", solve: true });
  await app.clock.advance("1 minute");
  await app.outbox.email[0]?.bounce({ reason: "no such mailbox" });
  const { ticket, messages } = await app.run(getTicket, { ticket: 1 });
  expect(ticket.state).toBe("open");
  expect(messages.at(-1)?.text).toBe(
    "The mail to julien@transalp.test did not arrive: no such mailbox",
  );
});
