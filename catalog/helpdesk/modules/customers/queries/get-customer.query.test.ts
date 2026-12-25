import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getCustomer } from "./get-customer.query.ts";

test("a customer comes with the people who write for it", async () => {
  const { app, ticket } = await withTicket();
  expect(await app.run(getCustomer, { id: ticket.customerId ?? "" })).toMatchObject({
    customer: { name: "Transalp", type: "standard", domain: "transalp.test" },
    contacts: [{ name: "Julien Arnaud" }],
  });
  await expect(app.run(getCustomer, { id: "cu_none" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
