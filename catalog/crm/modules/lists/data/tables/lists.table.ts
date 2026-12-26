import { many, table } from "@stackforge/sdk";

import { CompanyList } from "../../domain/entities/company-list.entity.ts";

export const lists = table("lists", {
  description: "Lists of companies, each with its own steps.",
  row: CompanyList,
  relations: { rows: many("listed", { by: "listId" }) },
  trash: { days: 30 },
});
