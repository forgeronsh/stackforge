import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { saveCustomer } from "../actions/save-customer.action.ts";
import { listCustomers } from "./list-customers.query.ts";

test("customers by type, or by the start of their name", async () => {
  const { app } = await withTicket();
  await app.run(saveCustomer, { name: "Mercier", type: "key" });
  const names = async (input: object) => (await app.run(listCustomers, input)).map((c) => c.name);
  expect(await names({})).toEqual(["Mercier", "Transalp"]);
  expect(await names({ type: "key" })).toEqual(["Mercier"]);
  expect(await names({ search: "trans" })).toEqual(["Transalp"]);
});
