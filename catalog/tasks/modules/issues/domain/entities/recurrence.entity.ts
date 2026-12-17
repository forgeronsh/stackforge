import { domainError, entity, z } from "@stackforge/sdk";

import { ZonedDay } from "../../../planning/index.ts";
import { IssueDraftFields } from "./template.entity.ts";

export const RecurrenceEvery = z.object({
  unit: z.enum(["day", "week", "month", "year"]),
  interval: z.int().min(1).max(12).default(1),
});

export const RecurrenceFields = z.object({
  teamId: z.string(),
  /** The issue to file each time. */
  fields: IssueDraftFields,
  every: RecurrenceEvery,
  /** First day an issue is filed, in the team's time zone. */
  startsOn: z.iso.date(),
  /** Hour of the day the issue is filed, 0 to 23, in the team's time zone. */
  hour: z.int().min(0).max(23).default(9),
});

/** An issue filed again and again: "Check the fire extinguishers" every month. */
const RecurrenceSchema = z.object({
  id: z.string(),
  ...RecurrenceFields.shape,
  creatorId: z.string(),
  /** Next time an issue is filed. */
  nextAt: z.date(),
  /** Count of issues filed so far, and the last one. */
  filed: z.int().min(0),
  lastIssueId: z.string().nullable(),
  pausedAt: z.date().nullable(),
});

export type RecurrenceRow = Readonly<z.output<typeof RecurrenceSchema>>;

const make = (v: z.input<typeof RecurrenceSchema>): RecurrenceRow =>
  Object.freeze(RecurrenceSchema.parse(v));

/** The day of the n-th occurrence after the start; a month too short takes its last day. */
function occurrence(startsOn: string, every: z.output<typeof RecurrenceEvery>, n: number): string {
  const step = n * every.interval;
  if (every.unit === "day") return ZonedDay.plusDays(startsOn, step);
  if (every.unit === "week") return ZonedDay.plusDays(startsOn, step * 7);
  const [y, m, d] = startsOn.split("-").map(Number) as [number, number, number];
  const months = every.unit === "month" ? step : step * 12;
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/**
 * The first time it files an issue after `after`, at its hour in the zone. Times missed while
 * paused or down are skipped: one issue, not a backlog of them.
 */
function nextAfter(recurrence: RecurrenceRow, after: Date, timeZone: string): Date {
  const at = (day: string) =>
    new Date(ZonedDay.midnight(day, timeZone).getTime() + recurrence.hour * 3_600_000);
  for (let n = 0; n < 50_000; n += 1) {
    const when = at(occurrence(recurrence.startsOn, recurrence.every, n));
    if (when > after) return when;
  }
  throw domainError("INVALID_INPUT", "The recurrence never comes back.");
}

export const Recurrence = entity("Recurrence", RecurrenceSchema, {
  nextAfter,
  /** After filing an issue: one more, and the next time. */
  filedOne(recurrence, issueId: string, now: Date, timeZone: string): RecurrenceRow {
    const next = nextAfter(recurrence, now, timeZone);
    return make({ ...recurrence, filed: recurrence.filed + 1, lastIssueId: issueId, nextAt: next });
  },
  pause(recurrence, now: Date): RecurrenceRow {
    return make({ ...recurrence, pausedAt: recurrence.pausedAt ?? now });
  },
  resume(recurrence, now: Date, timeZone: string): RecurrenceRow {
    const resumed = make({ ...recurrence, pausedAt: null });
    return make({ ...resumed, nextAt: nextAfter(resumed, now, timeZone) });
  },
});
