import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { saveCustomer } from "../../customers/actions/save-customer.action.ts";
import { openTicket } from "../actions/open-ticket.action.ts";
import { solveTickets } from "../actions/solve-tickets.action.ts";
import { updateTickets } from "../actions/update-tickets.action.ts";
import { listTickets } from "./list-tickets.query.ts";

async function withThree() {
  const mounted = await withTicket();
  const { app } = mounted;
  await app.run(saveCustomer, { name: "Mercier", type: "key", domain: "mercier.test" });
  const from = "customer" as const;
  await app.run(openTicket, { email: "c@mercier.test", subject: "Two", text: "Hi", from });
  await app.run(openTicket, { email: "x@small.test", subject: "Three", text: "Hi", from });
  return mounted;
}
const numbers = (got: { tickets: { number: number }[] }) => got.tickets.map((t) => t.number);

test("the ticket to answer first is at the top, whoever wrote first", async () => {
  const { app } = await withThree();
  const got = await app.run(listTickets, {});
  expect(numbers(got)).toEqual([2, 1, 3]);
  expect(got.tickets[0]).toMatchObject({ from: "C", company: "Mercier", customerType: "key" });
  expect(got.counts).toEqual({ open: 3, waiting: 0, snoozed: 0, solved: 0 });
});

test("views and filters keep what they say, and the counts are those of the view", async () => {
  const { app, bob } = await withThree();
  await app.run(updateTickets, { tickets: [1], assigneeId: "p_bob" });
  await app.run(solveTickets, { tickets: [3] });
  expect(numbers(await bob.run(listTickets, { assignee: "me" }))).toEqual([1]);
  const nobody = await app.run(listTickets, { assignee: "none" });
  expect(numbers(nobody)).toEqual([2]);
  expect(nobody.counts).toMatchObject({ open: 1, solved: 1 });
  expect(numbers(await app.run(listTickets, { customerType: "key" }))).toEqual([2]);
  expect(numbers(await app.run(listTickets, { state: "solved" }))).toEqual([3]);
});
