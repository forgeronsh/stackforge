import { action, domainError, z } from "@stackforge/sdk";

import type { DirectoryApi } from "../../directory/index.ts";
import { LeaveState, type LeaveRow } from "../domain/entities/leave.entity.ts";
import { timeOffDecided } from "../messages/time-off-decided.message.ts";

export const decide = action(
  {
    name: "timeoff.decide",
    description: "Approve or decline a time off that waits, for a manager above the person or HR.",
    access: "write",
    input: z.object({
      id: z.string(),
      approve: z.boolean(),
      comment: z.string().trim().max(500).nullable().default(null),
    }),
    output: z.object({ id: z.string(), state: LeaveState }),
  },
  async ({ id, approve, comment }, { leaves, ledger, modules, authorize, person, notify }) => {
    const leave: LeaveRow = await leaves.get(id);
    const asker = await (modules.directory as DirectoryApi).person(leave.personId);
    authorize("leave.decide", { asker, rules: await ledger.rules() });
    if (leave.state !== "waiting") throw domainError("CONFLICT", "It has its answer already.");
    const state = approve ? ("approved" as const) : ("declined" as const);
    await leaves.patch(id, { state, decidedBy: person.id, answer: comment || null });
    if (asker.memberId !== null && asker.memberId !== person.id)
      await notify(asker.memberId, timeOffDecided, {
        approved: approve,
        from: leave.from,
        answer: comment || null,
      });
    return { id, state };
  },
);
