import { one, table } from "@stackforge/sdk";

import { Paper } from "../../domain/entities/paper.entity.ts";

export const papers = table(
  "papers",
  {
    description: "The papers of each person: their contract, their interviews.",
    row: Paper,
    indexes: [["personId", "on"]],
    relations: { person: one("people", { by: "personId", onDelete: "cascade" }) },
  },
  {
    read: ({ person }) => person.has("hr") || { person: { memberId: person.id } },
    write: ({ person }) => person.has("hr"),
  },
);
