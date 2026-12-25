import { action, z } from "@stackforge/sdk";

import { Step } from "../domain/entities/step.entity.ts";

export const editStep = action(
  {
    name: "journeys.editStep",
    description: "Change the title, the owner or the day of a step.",
    access: "hr",
    input: Step.pick({ title: true, ownerId: true, due: true })
      .partial()
      .extend({ id: z.string() }),
    output: Step,
  },
  async ({ id, ...changes }, { steps }) => steps.patch(id, changes),
);
