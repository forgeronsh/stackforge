// What the team wants to win in a quarter. A quarter without its own target has the last one set
// before it, so that a target set once stays until someone changes it.
import { entity, z } from "@stackforge/sdk";

const TargetFields = z.object({
  /** The quarter: `2026-Q4`. */
  id: z.string().regex(/^\d{4}-Q[1-4]$/, "Name a quarter like 2026-Q4."),
  /** Zero: no target from this quarter on. */
  amount: z.number().min(0).max(1e12),
});
export type TargetRow = z.output<typeof TargetFields>;

export const Target = entity("Target", TargetFields);

/** The target of a quarter among those set; null when there is none. */
export function targetOf(targets: readonly TargetRow[], quarter: string): number | null {
  const last = targets
    .filter((t) => t.id <= quarter)
    .sort((a, b) => a.id.localeCompare(b.id))
    .at(-1);
  return last === undefined || last.amount === 0 ? null : last.amount;
}
