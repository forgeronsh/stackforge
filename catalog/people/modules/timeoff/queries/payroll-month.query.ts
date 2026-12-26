import { query, z } from "@stackforge/sdk";

import { lastOfMonth } from "../../../shared/days.ts";
import { Kind, Leave, LeaveState, type LeaveRow } from "../domain/entities/leave.entity.ts";

export const payrollMonth = query(
  {
    name: "timeoff.month",
    description:
      "What moves in the payroll of a month (YYYY-MM): the working days off of each person by kind, and what to check before (requests without an answer, sick leave without a certificate).",
    access: "hr",
    interfaces: ["web", "api"],
    input: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }),
    output: z.object({
      people: z.array(z.object({ personId: z.string(), days: z.partialRecord(Kind, z.number()) })),
      checks: z.array(
        Leave.pick({ id: true, personId: true, from: true, to: true }).extend({
          state: LeaveState,
        }),
      ),
    }),
  },
  async ({ month }, { leaves, ledger }) => {
    const [from, to] = [`${month}-01`, lastOfMonth(month)];
    const { region } = await ledger.rules();
    const rows: LeaveRow[] = await leaves.list({
      where: { state: { in: ["waiting", "approved"] }, from: { lte: to }, to: { gte: from } },
      orderBy: { from: "asc" },
      limit: 5000,
    });
    const people = new Map<string, Partial<Record<z.output<typeof Kind>, number>>>();
    for (const row of rows) {
      if (row.state !== "approved" || row.kind === null || row.kind === "home") continue;
      const days = people.get(row.personId) ?? {};
      days[row.kind] = (days[row.kind] ?? 0) + Leave.within(row, from, to, region);
      people.set(row.personId, days);
    }
    return {
      people: [...people].map(([personId, days]) => ({ personId, days })),
      checks: rows.filter(
        (row) => row.state === "waiting" || (row.kind === "sick" && row.certificateKey === null),
      ),
    };
  },
);
