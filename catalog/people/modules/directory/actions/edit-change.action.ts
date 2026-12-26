import { action, domainError, z } from "@stackforge/sdk";

import { DAY_PATTERN, dayOf } from "../../../shared/days.ts";
import { Change, type ChangeRow } from "../domain/entities/change.entity.ts";

export const editChange = action(
  {
    name: "directory.editChange",
    description:
      "Move a planned change to another day (on), cancel it, or bring a cancelled one back (cancelled: false).",
    access: "hr",
    input: z.object({
      id: z.string(),
      on: z.string().regex(DAY_PATTERN).optional(),
      cancelled: z.boolean().optional(),
    }),
    output: Change,
  },
  async ({ id, on, cancelled }, { changes, clock }) => {
    const change: ChangeRow = await changes.get(id);
    if (change.state === "applied")
      throw domainError("CONFLICT", "This change is done: plan another one to go back.");
    const next = {
      on: on ?? change.on,
      state: cancelled === undefined ? change.state : cancelled ? "cancelled" : "planned",
    } as const;
    if (next.state === "planned" && next.on <= dayOf(clock.now()))
      throw domainError("CONFLICT", "Choose a day to come.");
    return changes.patch(id, next);
  },
);
