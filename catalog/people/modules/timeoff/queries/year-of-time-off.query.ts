import { query, z } from "@stackforge/sdk";

import { lastOfMonth } from "../../../shared/days.ts";
import { Leave, type LeaveRow } from "../domain/entities/leave.entity.ts";

export const yearOfTimeOff = query(
  {
    name: "timeoff.year",
    description: "The working days off taken in a year, month by month, for the whole company.",
    access: "hr",
    input: z.object({ year: z.number().int().min(2000).max(2100) }),
    output: z.object({ months: z.array(z.number()).length(12) }),
  },
  async ({ year }, { leaves, ledger }) => {
    const { region } = await ledger.rules();
    const months = Array.from({ length: 12 }, () => 0);
    const where = {
      state: "approved",
      kind: { notIn: ["home", "school"] },
      from: { lte: `${year}-12-31` },
      to: { gte: `${year}-01-01` },
    };
    for await (const row of leaves.each({ where }) as AsyncIterable<LeaveRow>)
      months.forEach((_, i) => {
        const month = `${year}-${String(i + 1).padStart(2, "0")}`;
        months[i]! += Leave.within(row, `${month}-01`, lastOfMonth(month), region);
      });
    return { months };
  },
);
