import { table } from "@stackforge/sdk";

import { Rules } from "../../domain/entities/rules.entity.ts";

export const rules = table(
  "rules",
  { description: "The rules of time off, in one row.", row: Rules },
  { read: () => true, write: ({ person }) => person.has("hr") },
);
