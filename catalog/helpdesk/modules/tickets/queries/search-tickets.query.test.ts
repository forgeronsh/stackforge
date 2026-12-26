import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { openTicket } from "../actions/open-ticket.action.ts";
import { searchTickets } from "./search-tickets.query.ts";

test("finds by number, subject, what was said, who wrote and their company", async () => {
  const { app } = await withTicket();
  await app.run(openTicket, { email: "x@y.test", subject: "Printer", text: "It jams at gate 3" });
  const found = async (text: string) =>
    (await app.run(searchTickets, { text })).map((t) => t.number);
  expect(await found("#2")).toEqual([2]);
  expect(await found("credit")).toEqual([1]);
  expect(await found("jams")).toEqual([2]);
  expect(await found("arnaud")).toEqual([1]);
  expect(await found("transalp")).toEqual([1]);
  expect(await found("")).toEqual(expect.arrayContaining([1, 2]));
});
