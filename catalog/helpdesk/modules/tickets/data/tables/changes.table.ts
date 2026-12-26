import { table } from "@stackforge/sdk";

import { Change } from "../../domain/entities/change.entity.ts";

export const changes = table("changes", {
  description: "The last changes of each person, kept a day so that they can be undone.",
  row: Change,
  people: { personId: "about", before: "mention" },
  indexes: [["at"]],
});
