import { entity, z } from "@stackforge/sdk";

import { DAY_PATTERN } from "../../../../shared/days.ts";

export const Step = entity(
  "Step",
  z.object({
    id: z.string(),
    journeyId: z.string(),
    phase: z.number().int().min(0).max(2),
    title: z.string().trim().min(1).max(160),
    /** The person who does it; null: HR. */
    ownerId: z.string().nullable(),
    due: z.string().regex(DAY_PATTERN),
    done: z.boolean(),
    position: z.number().int(),
  }),
  {
    isLate: (step, day: string): boolean => !step.done && step.due < day,
  },
);
export type StepRow = Readonly<z.output<typeof Step>>;
