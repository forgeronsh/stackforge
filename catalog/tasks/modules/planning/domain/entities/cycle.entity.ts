import { domainError, entity, z } from "@stackforge/sdk";

import { ZonedDay } from "../value-objects/zoned-day.vo.ts";

const CycleSchema = z.object({
  id: z.string(),
  teamId: z.string(),
  /** 1, 2, 3... in the team. */
  number: z.int().min(1),
  /** A name of its own; "Cycle 12" when null. */
  name: z.string().trim().max(60).nullable(),
  description: z.string().max(2000),
  startsAt: z.date(),
  endsAt: z.date(),
  /** End of the rest after the cycle; equal to endsAt without cooldown. */
  cooldownEndsAt: z.date(),
  completedAt: z.date().nullable(),
});

export type CycleRow = Readonly<z.output<typeof CycleSchema>>;

/** The cycle settings of a team, as the teams module keeps them. */
export interface CycleSettings {
  enabled: boolean;
  weeks: number;
  startDay: number;
  cooldownWeeks: number;
  upcoming: number;
}

export interface CyclePlan {
  /** Cycles whose end has passed: to complete, their open issues to roll over. */
  complete: CycleRow[];
  /** Cycles to create so that the team has its current one and `upcoming` ahead. */
  create: { number: number; startsAt: Date; endsAt: Date; cooldownEndsAt: Date }[];
}

const make = (values: z.input<typeof CycleSchema>): CycleRow =>
  Object.freeze(CycleSchema.parse(values));

export const Cycle = entity("Cycle", CycleSchema, {
  edit(cycle, changes: { name?: string | null; description?: string }): CycleRow {
    if (cycle.completedAt) throw domainError("CONFLICT", "A completed cycle does not change.");
    return make({ ...cycle, ...changes });
  },
  complete(cycle, now: Date): CycleRow {
    return cycle.completedAt ? cycle : make({ ...cycle, completedAt: now });
  },
  label(cycle): string {
    return cycle.name ?? `Cycle ${cycle.number}`;
  },
  /** Running now: started, not ended. */
  isCurrent(cycle, now: Date): boolean {
    return cycle.completedAt === null && cycle.startsAt <= now && now < cycle.endsAt;
  },
  /** In its cooldown now: no issue goes into it. */
  inCooldown(cycle, now: Date): boolean {
    return cycle.endsAt <= now && now < cycle.cooldownEndsAt;
  },
  /**
   * What the calendar asks for now: complete the cycles that ended, create the missing ones.
   * The first cycle starts on the last start day on or before today, at midnight in the zone.
   */
  plan(
    _cycle,
    cycles: readonly CycleRow[],
    settings: CycleSettings,
    timeZone: string,
    now: Date,
  ): CyclePlan {
    const complete = cycles.filter((c) => c.completedAt === null && c.endsAt <= now);
    if (!settings.enabled) return { complete, create: [] };
    const sorted = [...cycles].sort((a, b) => a.number - b.number);
    const last = sorted.at(-1);
    const period = settings.weeks + settings.cooldownWeeks;
    let startDay: string;
    let number: number;
    if (last === undefined) {
      const today = ZonedDay.of("", now, timeZone);
      const back = (ZonedDay.weekday(today) - settings.startDay + 7) % 7;
      startDay = ZonedDay.plusDays(today, -back);
      number = 1;
    } else {
      startDay = ZonedDay.of("", last.cooldownEndsAt, timeZone);
      number = last.number + 1;
    }
    const create: CyclePlan["create"] = [];
    const ahead = () =>
      [...sorted, ...create.map((c) => ({ ...c, completedAt: null }))].filter(
        (c) => c.startsAt > now,
      ).length;
    const covered = () =>
      [...sorted, ...create].some((c) => c.startsAt <= now && now < c.cooldownEndsAt);
    for (let guard = 0; guard < 200 && !(covered() && ahead() >= settings.upcoming); guard += 1) {
      const endsDay = ZonedDay.plusDays(startDay, settings.weeks * 7);
      const restDay = ZonedDay.plusDays(startDay, period * 7);
      const next = {
        number,
        startsAt: ZonedDay.midnight(startDay, timeZone),
        endsAt: ZonedDay.midnight(endsDay, timeZone),
        cooldownEndsAt: ZonedDay.midnight(restDay, timeZone),
      };
      // Cycles wholly in the past (cycles were off for a while) are skipped, numbers too.
      if (next.cooldownEndsAt > now) create.push(next);
      startDay = restDay;
      number += 1;
    }
    return { complete, create };
  },
});
