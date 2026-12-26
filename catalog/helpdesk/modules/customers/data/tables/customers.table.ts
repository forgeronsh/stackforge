import { table } from "@stackforge/sdk";

import { Customer } from "../../domain/entities/customer.entity.ts";

export const customers = table("customers", {
  description: "The companies that write to the desk.",
  row: Customer,
  indexes: [["domain"]],
  people: { managerId: "mention" },
  search: { name: 5, domain: 1 },
});
