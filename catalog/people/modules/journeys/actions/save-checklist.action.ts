import { action, z } from "@stackforge/sdk";

import { Checklist } from "../domain/entities/checklist.entity.ts";

export const saveChecklist = action(
  {
    name: "journeys.saveChecklist",
    description:
      "Create a checklist (no id) or change one: its name and its steps. What has already started keeps its own steps.",
    access: "hr",
    input: Checklist.omit({ id: true }).extend({ id: z.string().optional() }),
    output: Checklist,
  },
  async ({ id, ...input }, { checklists, ids }) => {
    if (id !== undefined && (await checklists.find(id)) !== null)
      return checklists.save({ id, ...input });
    return checklists.insert({ id: id ?? ids.next("cl"), ...input });
  },
);
