import { query, z } from "@stackforge/sdk";

import { Checklist } from "../domain/entities/checklist.entity.ts";

export const listChecklists = query(
  {
    name: "journeys.checklists",
    description: "The checklists an arrival or a departure starts from.",
    access: "hr",
    input: z.object({}),
    output: z.array(Checklist),
  },
  async (_input, { checklistBook }) => checklistBook.all(),
);
