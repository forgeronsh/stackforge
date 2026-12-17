import { entity, z } from "@stackforge/sdk";

/**
 * A cycle on one day: its scope, what was started and what was done, in points when the team
 * estimates and in issues otherwise. The burn-up chart is these days in a row.
 */
export const CycleSnapshot = entity(
  "CycleSnapshot",
  z.object({
    /** `<cycleId>:<day>`: one per cycle and day, written again during the day. */
    id: z.string(),
    cycleId: z.string(),
    day: z.iso.date(),
    unit: z.enum(["points", "issues"]),
    scope: z.number().min(0),
    started: z.number().min(0),
    completed: z.number().min(0),
  }),
);
export type CycleSnapshotRow = Readonly<z.output<typeof CycleSnapshot>>;

/** Linear's measure: done counts in full, started for a quarter. */
export function cycleSuccess(s: { scope: number; started: number; completed: number }): number {
  if (s.scope === 0) return 0;
  return Math.round(((s.completed + 0.25 * s.started) / s.scope) * 100);
}
