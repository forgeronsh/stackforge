import { entity, z } from "@stackforge/sdk";

import { addMonths, daysBetween, lastOfMonth } from "../../../../shared/days.ts";
import { Counter } from "./leave.entity.ts";

/** A line of a counter: days earned, lost, or corrected by HR. */
export const Entry = entity(
  "Entry",
  z.object({
    id: z.string(),
    personId: z.string(),
    kind: Counter,
    days: z.number().min(-365).max(365),
    on: z.string(),
    reason: z.string().max(200),
  }),
  {},
);
export type EntryRow = Readonly<z.output<typeof Entry>>;

const round = (n: number) => Math.round(n * 100) / 100;

/** The days of paid leave a month earns, for the part of it worked. */
export function earnedIn(month: string, startOn: string, perMonth: number): number {
  const all = daysBetween(`${month}-01`, lastOfMonth(month));
  return round((perMonth * all.filter((day) => day >= startOn).length) / all.length);
}

/** The RTT of a year, for the months left from the first day, in half days. */
export function rttFor(year: number, startOn: string, perYear: number): number {
  const months = Array.from({ length: 12 }, (_, i) => addMonths(`${year}-01`, i));
  const here = months.filter((month) => month >= startOn.slice(0, 7)).length;
  return Math.round((perYear * here * 2) / 12) / 2;
}
