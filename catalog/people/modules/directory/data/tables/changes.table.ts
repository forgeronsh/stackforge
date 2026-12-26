import { one, table } from "@stackforge/sdk";

import { Change } from "../../domain/entities/change.entity.ts";

export const changes = table(
  "changes",
  {
    description: "What changed or will change in a person's file, and on which day.",
    row: Change,
    indexes: [["state", "on"]],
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
