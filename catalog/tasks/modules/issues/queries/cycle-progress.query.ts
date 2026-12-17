import { query, z } from "@stackforge/sdk";

import type { CycleRow } from "../../planning/index.ts";
import {
  CycleSnapshot,
  cycleSuccess,
  type CycleSnapshotRow,
} from "../domain/entities/cycle-snapshot.entity.ts";

export const cycleProgress = query(
  {
    name: "issues.cycleProgress",
    description:
      "How a cycle goes: scope, started and done now (points or issues), the success rate (done in full, started a quarter), the day-by-day burn-up, and the team's capacity from its last three completed cycles.",
    access: "read",
    input: z.object({ cycleId: z.string() }),
    output: z.object({
      unit: z.enum(["points", "issues"]),
      scope: z.number(),
      started: z.number(),
      completed: z.number(),
      success: z.int(),
      days: z.array(CycleSnapshot),
      capacity: z.number().nullable(),
    }),
  },
  async ({ cycleId }, { tracker, progress, snapshots, db, authorize }) => {
    const cycle: CycleRow = await tracker.planning().cycle(cycleId);
    authorize("team.read", await tracker.teams().team(cycle.teamId));
    const now = await progress.measure(cycle);
    const days: CycleSnapshotRow[] = (await snapshots.list({ where: { cycleId } })).sort(
      (a: CycleSnapshotRow, b: CycleSnapshotRow) => a.day.localeCompare(b.day),
    );
    // Capacity: what the last three completed cycles of the team finished, on average.
    const finished = (await db
      .selectFrom("snapshots")
      .select(["cycleId", "day", "completed"])
      .where("cycleId", "!=", cycleId)
      .execute()) as { cycleId: string; day: string; completed: number }[];
    const lastDay = new Map<string, { day: string; completed: number }>();
    for (const s of finished) {
      const seen = lastDay.get(s.cycleId);
      if (!seen || s.day > seen.day) lastDay.set(s.cycleId, s);
    }
    const team: CycleRow[] = [];
    for (const id of lastDay.keys()) {
      const other: CycleRow = await tracker.planning().cycle(id);
      if (other.teamId === cycle.teamId && other.completedAt !== null) team.push(other);
    }
    const recent = team.sort((a, b) => b.number - a.number).slice(0, 3);
    const capacity =
      recent.length === 0
        ? null
        : Math.round(
            (recent.reduce((t, c) => t + lastDay.get(c.id)!.completed, 0) / recent.length) * 10,
          ) / 10;
    return { ...now, success: cycleSuccess(now), days, capacity };
  },
);
