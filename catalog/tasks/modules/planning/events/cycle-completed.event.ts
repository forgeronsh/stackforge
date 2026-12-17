import { event, z } from "@stackforge/sdk";

export const cycleCompleted = event({
  name: "cycle.completed",
  description: "A cycle ended: its unfinished issues roll over to the next one.",
  payload: z.object({
    cycleId: z.string(),
    teamId: z.string(),
    nextCycleId: z.string().nullable(),
  }),
});
