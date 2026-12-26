import { one, table } from "@stackforge/sdk";

import { Listed } from "../../domain/entities/company-list.entity.ts";

export const listed = table("listed", {
  description: "The companies of each list, and the step they are in.",
  row: Listed,
  unique: [["listId", "companyId"]],
  indexes: [["companyId"]],
  relations: {
    list: one("lists", { by: "listId", onDelete: "cascade" }),
    company: one("companies", { by: "companyId", onDelete: "cascade" }),
  },
  trash: { days: 30 },
});
