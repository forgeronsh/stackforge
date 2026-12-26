import { one, table } from "@stackforge/sdk";

import { Entry } from "../../domain/entities/entry.entity.ts";

export const entries = table(
  "entries",
  {
    description: "What each counter gained or lost: earned each month, lost, corrected by HR.",
    row: Entry,
    indexes: [["personId", "kind"]],
    relations: { person: one("people", { by: "personId", onDelete: "cascade" }) },
  },
  {
    read: ({ person }) =>
      person.has("hr") || {
        OR: [{ person: { memberId: person.id } }, { person: { above: { has: person.id } } }],
      },
    write: ({ person }) => person.has("hr"),
  },
);
