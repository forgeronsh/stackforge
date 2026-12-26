import { query, z } from "@stackforge/sdk";

import { DAY_PATTERN, dayOf } from "../../../shared/days.ts";
import type { DirectoryApi } from "../../directory/index.ts";
import type { LeaveRow } from "../domain/entities/leave.entity.ts";

export const whoIsAway = query(
  {
    name: "timeoff.away",
    description:
      "Who is away between two days, today by default: names and dates, never why. For days of remote work, see remote.",
    access: "read",
    input: z.object({
      from: z.string().regex(DAY_PATTERN).optional(),
      to: z.string().regex(DAY_PATTERN).optional(),
    }),
    output: z.array(
      z.object({ name: z.string(), from: z.string(), to: z.string(), remote: z.boolean() }),
    ),
  },
  async (input, { leaves, modules, clock }) => {
    const from = input.from ?? dayOf(clock.now());
    const rows: LeaveRow[] = await leaves.list({
      where: { state: "approved", from: { lte: input.to ?? from }, to: { gte: from } },
      orderBy: { from: "asc" },
      limit: 500,
    });
    const everyone = await (modules.directory as DirectoryApi).all();
    const names = new Map(everyone.map((p) => [p.id, p.name]));
    return rows.map((row) => ({
      name: names.get(row.personId)!,
      from: row.from,
      to: row.to,
      remote: row.kind === "home",
    }));
  },
);
