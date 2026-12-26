import { action, z } from "@stackforge/sdk";

import { Step, type StepRow } from "../domain/entities/step.entity.ts";

export const addStep = action(
  {
    name: "journeys.addStep",
    description: "Add a step to one arrival or departure. Without an owner, HR does it.",
    access: "hr",
    input: Step.pick({ journeyId: true, phase: true, title: true, due: true }).extend({
      ownerId: z.string().nullable().default(null),
    }),
    output: Step,
  },
  async (input, { journeys, steps, ids }) => {
    await journeys.get(input.journeyId);
    const [last]: StepRow[] = await steps.list({
      where: { journeyId: input.journeyId },
      orderBy: { position: "desc" },
      limit: 1,
    });
    const position = (last?.position ?? -1) + 1;
    return steps.insert({ ...input, id: ids.next("st"), done: false, position });
  },
);
