import { table } from "@stackforge/sdk";

import { Contact } from "../../domain/entities/contact.entity.ts";

export const contacts = table("contacts", {
  description: "The people who write, each with one address.",
  row: Contact,
  unique: [["email"]],
  indexes: [["customerId"]],
  search: { name: 5, email: 2 },
});
