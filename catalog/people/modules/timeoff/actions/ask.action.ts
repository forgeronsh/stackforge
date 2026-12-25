import { action, domainError, z } from "@stackforge/sdk";

import { DAY_PATTERN, dayOf } from "../../../shared/days.ts";
import type { PersonRow } from "../../directory/index.ts";
import { AskedKind, Leave } from "../domain/entities/leave.entity.ts";
import { timeOffAsked } from "../messages/time-off-asked.message.ts";

export const ask = action(
  {
    name: "timeoff.ask",
    description:
      "Ask for time off: paid leave, RTT, a family event, unpaid leave, working from home or school. It waits for the manager. HR may write it for someone (personId): it is then approved.",
    access: "write",
    input: z.object({
      kind: AskedKind,
      from: z.string().regex(DAY_PATTERN),
      to: z.string().regex(DAY_PATTERN),
      half: z.boolean().default(false),
      note: z.string().trim().max(500).nullable().default(null),
      personId: z.string().optional(),
    }),
    output: Leave.omit({ certificateKey: true, before: true, cancelledAt: true }),
  },
  async ({ personId, ...wish }, { desk, notify, clock, person }) => {
    const who: PersonRow = await desk.whose(personId);
    const mine = who.memberId === person.id;
    if (mine && !person.has("hr") && wish.from < dayOf(clock.now()))
      throw domainError("CONFLICT", "These days are past: ask HR to write them.");
    const leave = await desk.book({
      ...wish,
      personId: who.id,
      state: mine ? "waiting" : "approved",
    });
    const manager = who.above[0];
    if (mine && manager !== undefined)
      await notify(manager, timeOffAsked, { name: who.name, days: leave.days, id: leave.id });
    return leave;
  },
);
