import { table } from "@stackforge/sdk";

import { Team } from "../../domain/entities/team.entity.ts";

export const teams = table(
  "teams",
  { description: "The teams of the company, in their order.", row: Team },
  { read: () => true, write: ({ person }) => person.has("hr") },
);
