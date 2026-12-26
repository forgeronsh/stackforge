import { action, z } from "@stackforge/sdk";

import { Step } from "../domain/entities/step.entity.ts";

export const tickStep = action(
  {
    name: "journeys.tick",
    description:
      "Say that a step of an arrival or a departure is done, or not. For who does it, the managers above and HR.",
    access: "write",
    input: z.object({ id: z.string(), done: z.boolean() }),
    output: Step,
  },
  // The rights of the table refuse the step of someone else.
  async ({ id, done }, { steps }) => steps.patch(id, { done }),
);
