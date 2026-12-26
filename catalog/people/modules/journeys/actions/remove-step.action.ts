import { action, z } from "@stackforge/sdk";

export const removeStep = action(
  {
    name: "journeys.removeStep",
    description: "Take a step off one arrival or departure.",
    access: "hr",
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string() }),
  },
  async ({ id }, { steps }) => {
    await steps.delete(id);
    return { id };
  },
);
