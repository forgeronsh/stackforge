// Keeps the cycles of a team in line with its settings: completes the ended ones, creates the
// current and upcoming ones. Used by the hourly job and when a lead asks for it.
import { service, type Context } from "@stackforge/sdk";

import type { TeamRow } from "../../teams/index.ts";
import { Cycle, type CycleRow } from "../domain/entities/cycle.entity.ts";

export const calendar = service("calendar", ({ cycles, ids, clock, events }: Context) => ({
  async roll(team: TeamRow): Promise<{ completed: CycleRow[]; created: CycleRow[] }> {
    const now = clock.now();
    const existing: CycleRow[] = await cycles.list({ where: { teamId: team.id } });
    const settings = team.archivedAt
      ? { ...team.settings.cycles, enabled: false }
      : team.settings.cycles;
    const plan = Cycle.plan(
      existing[0] as CycleRow,
      existing,
      settings,
      team.settings.timezone,
      now,
    );
    const created: CycleRow[] = [];
    for (const c of plan.create) {
      created.push(
        await cycles.insert(
          Cycle.create({
            ...c,
            id: ids.next("cy"),
            teamId: team.id,
            name: null,
            description: "",
            completedAt: null,
          }),
        ),
      );
    }
    const all = [...existing, ...created].sort((a, b) => a.number - b.number);
    const completed: CycleRow[] = [];
    for (const ended of plan.complete.sort((a, b) => a.number - b.number)) {
      completed.push(await cycles.update(Cycle.complete(ended, now)));
      const next = all.find(
        (c) => c.number > ended.number && c.completedAt === null && c.endsAt > now,
      );
      events.emit("cycle.completed", {
        cycleId: ended.id,
        teamId: team.id,
        nextCycleId: next?.id ?? null,
      });
    }
    return { completed, created };
  },
}));
