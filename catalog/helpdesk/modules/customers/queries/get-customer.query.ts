import { query, z } from "@stackforge/sdk";

import { Contact } from "../domain/entities/contact.entity.ts";
import { Customer } from "../domain/entities/customer.entity.ts";

export const getCustomer = query(
  {
    name: "customers.get",
    description: "One customer by id, with the people who write for it.",
    access: "read",
    input: z.object({ id: z.string() }),
    output: z.object({ customer: Customer, contacts: z.array(Contact) }),
    cliArgs: ["id"],
  },
  async ({ id }, { customers, contacts }) => ({
    customer: await customers.get(id),
    contacts: await contacts.list({ where: { customerId: id }, orderBy: { name: "a-z" } }),
  }),
);
