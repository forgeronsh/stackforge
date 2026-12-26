import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { listTickets } from "../queries/list-tickets.query.ts";
import { mergeTickets } from "./merge-tickets.action.ts";
import { openTicket } from "./open-ticket.action.ts";
import { replyTicket } from "./reply-ticket.action.ts";
import { undoChange } from "./undo-change.action.ts";

test("messages move to the other ticket, and come back with undo", async () => {
  const { app } = await withTicket();
  await app.run(openTicket, {
    email: "julien@transalp.test",
    subject: "Same thing",
    text: "Any news?",
    from: "customer",
  });
  const { change } = await app.run(mergeTickets, { ticket: 2, into: 1 });
  const texts = async (n: number) =>
    (await app.run(getTicket, { ticket: n })).messages.map((m) => m.text);
  expect(await texts(1)).toEqual(["Did you send it?", "Any news?", "#2 merged here by Ada Martin"]);
  expect((await app.run(getTicket, { ticket: 2 })).mergedInto).toBe(1);
  expect((await app.run(listTickets, {})).tickets.map((t) => t.number)).toEqual([1]);
  await expect(app.run(replyTicket, { ticket: 2, text: "Hi" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await app.run(undoChange, { change });
  expect(await texts(1)).toEqual(["Did you send it?"]);
  expect(await texts(2)).toEqual(["Any news?"]);
});

test("a ticket is not merged into itself", async () => {
  const { app } = await withTicket();
  await expect(app.run(mergeTickets, { ticket: 1, into: 1 })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});
