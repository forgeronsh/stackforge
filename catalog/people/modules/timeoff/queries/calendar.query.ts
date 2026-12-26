import { domainError, query, z } from "@stackforge/sdk";

import { addDays, DAY_PATTERN, daysBetween, gap, holidayOn } from "../../../shared/days.ts";
import { Leave } from "../domain/entities/leave.entity.ts";

export const calendar = query(
  {
    name: "timeoff.calendar",
    description:
      "Who is away between two days, 100 days apart at most, with the public holidays. The kind shows to who may know it.",
    access: "read",
    interfaces: ["web", "api"],
    input: z.object({ from: z.string().regex(DAY_PATTERN), to: z.string().regex(DAY_PATTERN) }),
    output: z.object({
      holidays: z.record(z.string(), z.string()),
      leaves: z.array(
        Leave.pick({
          id: true,
          personId: true,
          kind: true,
          from: true,
          to: true,
          half: true,
          days: true,
          state: true,
          note: true,
        }),
      ),
    }),
  },
  async ({ from, to }, { leaves, ledger }) => {
    if (gap(from, to) > 100) throw domainError("CONFLICT", "Ask for 100 days at most.");
    const { region } = await ledger.rules();
    const holidays: Record<string, string> = {};
    // A week more on each side: a time off that sticks out counts its days too.
    for (const day of daysBetween(addDays(from, -7), addDays(to, 7))) {
      const name = holidayOn(day, region);
      if (name !== undefined) holidays[day] = name;
    }
    return {
      holidays,
      leaves: await leaves.list({
        where: { state: { in: ["waiting", "approved"] }, from: { lte: to }, to: { gte: from } },
        orderBy: { from: "asc" },
        limit: 5000,
      }),
    };
  },
);
