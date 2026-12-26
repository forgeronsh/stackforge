import { one, table } from "@stackforge/sdk";

import { IssueLink } from "../../domain/entities/issue-link.entity.ts";

export const issues = table("issues", {
  description: "The issues of Tasks filed from a record.",
  row: IssueLink,
  indexes: [["companyId"], ["dealId"], ["personId"]],
  relations: {
    company: one("companies", { by: "companyId", onDelete: "cascade" }),
    deal: one("deals", { by: "dealId", onDelete: "cascade" }),
    person: one("people", { by: "personId", onDelete: "cascade" }),
  },
  trash: { days: 30 },
});
