import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { listTickets } from "../queries/list-tickets.query.ts";
import { readTicket } from "./read-ticket.action.ts";

test("each person reads for themselves, and can mark as unread", async () => {
  const { app, bob } = await withTicket();
  const unread = async (who: typeof app) =>
    (await who.run(listTickets, {})).tickets.map((t) => t.unread);
  await app.run(readTicket, { ticket: 1 });
  expect(await unread(app)).toEqual([false]);
  expect(await unread(bob)).toEqual([true]);
  await app.run(readTicket, { ticket: 1, unread: true });
  expect(await unread(app)).toEqual([true]);
});
