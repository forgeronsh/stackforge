import { many, one, table } from "@stackforge/sdk";

import { Journey } from "../../domain/entities/journey.entity.ts";

export const journeys = table(
  "journeys",
  {
    description: "Each arrival and each departure.",
    row: Journey,
    indexes: [["cancelled", "on"]],
    relations: {
      person: one("people", { by: "personId", onDelete: "cascade" }),
      steps: many("steps", { by: "journeyId" }),
    },
  },
  {
    // HR, the managers above, and who has a step to do.
    read: ({ person }) =>
      person.has("hr") || {
        OR: [
          { person: { above: { has: person.id } } },
          { steps: { some: { owner: { memberId: person.id } } } },
        ],
      },
    write: ({ person }) => person.has("hr"),
  },
);
