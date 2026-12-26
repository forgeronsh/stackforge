import { table } from "@stackforge/sdk";

import { Recurrence } from "../../domain/entities/recurrence.entity.ts";

export const recurrences = table("recurrences", {
  description: "Issues filed again on a schedule, and when the next one is due.",
  row: Recurrence,
  people: { creatorId: "mention", fields: "mention" },
  indexes: [["teamId"], ["nextAt"]],
});
