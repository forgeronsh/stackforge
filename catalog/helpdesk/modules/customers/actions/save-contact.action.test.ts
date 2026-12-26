import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getCustomer } from "../queries/get-customer.query.ts";
import { saveContact } from "./save-contact.action.ts";
import { saveCustomer } from "./save-customer.action.ts";

test("a person changes name and company", async () => {
  const { app, ticket } = await withTicket();
  const { id } = await app.run(saveCustomer, { name: "Mercier" });
  await app.run(saveContact, { id: ticket.contactId, name: "Julie Arnaud", customerId: id });
  const { contacts } = await app.run(getCustomer, { id });
  expect(contacts).toMatchObject([{ name: "Julie Arnaud", email: "julien@transalp.test" }]);
  await expect(
    app.run(saveContact, { id: ticket.contactId, customerId: "cu_none" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});
