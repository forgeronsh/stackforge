import { query, z } from "@stackforge/sdk";

import { Customer } from "../domain/entities/customer.entity.ts";

export const listCustomers = query(
  {
    name: "customers.list",
    description:
      "The customers by name, of one type (key, standard, small) or all. Their open tickets and how often they were answered on time are in tickets.byCustomer.",
    access: "read",
    input: z.object({
      type: Customer.shape.type.optional(),
      search: z.string().max(200).optional(),
    }),
    output: z.array(Customer),
  },
  async ({ type, search }, { customers }) => {
    const where = type === undefined ? {} : { type };
    if (!search?.trim()) return customers.list({ where, orderBy: { name: "a-z" }, limit: 1_000 });
    const found = await customers.search(search, { where, limit: 50 });
    return found.map((r: { row: unknown }) => r.row);
  },
);
