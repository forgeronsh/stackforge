import { table } from "@stackforge/sdk";

import { HistoryEntry } from "../../domain/entities/history-entry.entity.ts";

export const history = table("history", {
  description: "What happened to each issue, who did it and when.",
  row: HistoryEntry,
  people: { actorId: "mention", changes: "mention" },
  indexes: [["issueId"]],
});
