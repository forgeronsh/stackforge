import { action, domainError, z } from "@stackforge/sdk";

import type { DirectoryApi } from "../../directory/index.ts";
import type { LeaveRow } from "../domain/entities/leave.entity.ts";
import { certificateMissing } from "../messages/certificate-missing.message.ts";
import { timeOffAsked } from "../messages/time-off-asked.message.ts";

export const remind = action(
  {
    name: "timeoff.remind",
    description:
      "Before payroll: remind the manager of a request that waits, or ask the person for the certificate that is missing.",
    access: "hr",
    interfaces: ["web", "api"],
    input: z.object({ id: z.string() }),
    output: z.object({ told: z.string() }),
  },
  async ({ id }, { leaves, modules, notify }) => {
    const leave: LeaveRow = await leaves.get(id);
    const who = await (modules.directory as DirectoryApi).person(leave.personId);
    if (leave.state === "waiting" && who.above[0] !== undefined) {
      await notify(who.above[0], timeOffAsked, { name: who.name, days: leave.days, id });
      return { told: who.above[0] };
    }
    if (leave.kind !== "sick" || who.memberId === null)
      throw domainError("CONFLICT", "There is nobody to remind.");
    await notify(who.memberId, certificateMissing, { from: leave.from });
    return { told: who.memberId };
  },
);
