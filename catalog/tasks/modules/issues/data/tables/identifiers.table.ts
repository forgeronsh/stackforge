import { table } from "@stackforge/sdk";

import { IssueKeyRecord } from "../../domain/entities/issue-key.entity.ts";

export const identifiers = table("identifiers", {
  description: "Every key an issue holds or held, OPS-142, each taken once.",
  row: IssueKeyRecord,
  indexes: [["issueId"], ["teamId", "number"]],
});
