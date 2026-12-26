import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { openTicket } from "../../tickets/actions/open-ticket.action.ts";
import { listCustomers } from "../queries/list-customers.query.ts";
import { saveCustomer } from "./save-customer.action.ts";

test("a customer becomes a key account; its next ticket is due sooner", async () => {
  const { app, ticket } = await withTicket();
  expect(ticket.replyDue).toEqual(new Date("2027-01-04T13:00:00Z"));
  await app.run(saveCustomer, { id: ticket.customerId ?? "", type: "key" });
  const next = await app.run(openTicket, {
    email: "julien@transalp.test",
    subject: "Again",
    text: "Hello?",
    from: "customer",
  });
  expect(next.replyDue).toEqual(new Date("2027-01-04T10:00:00Z"));
});

test("two customers never have the same name", async () => {
  const { app } = await withTicket();
  await expect(app.run(saveCustomer, { name: "transalp" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await app.run(saveCustomer, { name: "Mercier", domain: "mercier.test" });
  expect((await app.run(listCustomers, {})).map((c) => c.name)).toEqual(["Mercier", "Transalp"]);
});
