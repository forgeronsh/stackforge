import { one, table } from "@stackforge/sdk";

import { Contact } from "../../domain/entities/contact.entity.ts";

export const people = table("people", {
  description: "The people of the companies.",
  row: Contact,
  unique: [["email"]],
  indexes: [["companyId"], ["name"]],
  relations: { company: one("companies", { by: "companyId", onDelete: "cascade" }) },
  trash: { days: 30 },
  search: { name: 10, email: 4, role: 2 },
  customFields: true,
});
