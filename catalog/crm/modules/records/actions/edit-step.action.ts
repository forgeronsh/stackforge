import { action, z } from "@stackforge/sdk";

import { NextStep, StepFields } from "../domain/entities/next-step.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const editStep = action(
  {
    name: "records.editStep",
    description: "Change a next step: its title, its kind, the day it is due or who does it.",
    access: "write",
    input: z.object({
      stepId: z.string(),
      set: StepFields.pick({ title: true, kind: true, dueOn: true, ownerId: true }).partial(),
    }),
    output: NextStep,
  },
  async ({ stepId, set }, ctx) => {
    await (ctx.ledger as Ledger).changed();
    return ctx.steps.patch(stepId, set);
  },
);
