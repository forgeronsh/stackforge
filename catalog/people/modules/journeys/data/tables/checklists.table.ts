import { table } from "@stackforge/sdk";

import { Checklist } from "../../domain/entities/checklist.entity.ts";

export const checklists = table(
  "checklists",
  { description: "The steps an arrival or a departure starts with.", row: Checklist },
  { read: ({ person }) => person.has("hr"), write: ({ person }) => person.has("hr") },
);
