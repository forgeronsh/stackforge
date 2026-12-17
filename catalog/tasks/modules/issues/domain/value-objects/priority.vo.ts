import { vo, z } from "@stackforge/sdk";

/** Linear's priorities: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export const Priority = vo("Priority", z.int().min(0).max(4), {
  label: (priority) => ["No priority", "Urgent", "High", "Medium", "Low"][priority]!,
  /** For sorting: urgent first, no priority last. */
  rank: (priority) => (priority === 0 ? 5 : priority),
});
