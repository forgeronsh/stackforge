import { one, table } from "@stackforge/sdk";

import { Step } from "../../domain/entities/step.entity.ts";

export const steps = table(
  "steps",
  {
    description: "The steps of each arrival and departure.",
    row: Step,
    indexes: [["journeyId", "position"], ["ownerId"]],
    relations: {
      journey: one("journeys", { by: "journeyId", onDelete: "cascade" }),
      owner: one("people", { by: "ownerId", onDelete: "setNull" }),
    },
  },
  {
    read: ({ person }) =>
      person.has("hr") || {
        OR: [
          { owner: { memberId: person.id } },
          { journey: { person: { above: { has: person.id } } } },
        ],
      },
    insert: ({ person }) => person.has("hr"),
    delete: ({ person }) => person.has("hr"),
  },
);
