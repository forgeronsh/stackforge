import { action, domainError, z } from "@stackforge/sdk";

import { dayOf } from "../../../shared/days.ts";
import type { DirectoryApi } from "../../directory/index.ts";
import { Leave, LeaveState, type LeaveRow } from "../domain/entities/leave.entity.ts";

export const cancel = action(
  {
    name: "timeoff.cancel",
    description:
      "Cancel a time off that has not started: one's own, or anyone's at any time for HR. With undo, take back a cancelling of the last ten minutes.",
    access: "write",
    input: z.object({ id: z.string(), undo: z.boolean().default(false) }),
    output: z.object({ id: z.string(), state: LeaveState }),
  },
  async ({ id, undo }, { leaves, modules, person, clock }) => {
    const leave: LeaveRow = await leaves.get(id);
    const me = await (modules.directory as DirectoryApi).me();
    if (!person.has("hr") && leave.personId !== me?.id)
      throw domainError("FORBIDDEN", "Only the person or HR cancels a time off.");
    if (undo) {
      if (!Leave.canRestore(leave, clock.now()))
        throw domainError("CONFLICT", "It is too late to take it back: ask again.");
      const state = leave.before ?? "waiting";
      await leaves.patch(id, { state, before: null, cancelledAt: null });
      return { id, state };
    }
    if (!Leave.holds(leave)) throw domainError("CONFLICT", "This time off is not booked.");
    if (!person.has("hr") && leave.from <= dayOf(clock.now()))
      throw domainError("CONFLICT", "It has started: ask HR to change it.");
    await leaves.patch(id, {
      state: "cancelled",
      before: leave.state,
      cancelledAt: clock.now(),
    });
    return { id, state: "cancelled" as const };
  },
);
