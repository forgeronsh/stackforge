import { vo, z } from "@stackforge/sdk";

const DAY_MS = 86_400_000;

/** Minutes the zone is ahead of UTC at that instant. */
function offsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((local - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

/** A calendar day, `2027-01-04`, read in a time zone. */
export const ZonedDay = vo("ZonedDay", z.iso.date(), {
  /** The day an instant falls on in the zone. */
  of: (_day, at: Date, timeZone: string): string =>
    new Date(at.getTime() + offsetMinutes(at, timeZone) * 60_000).toISOString().slice(0, 10),
  /** Midnight of the day in the zone, as an instant. */
  midnight: (day, timeZone: string): Date => {
    const utc = Date.parse(`${day}T00:00:00Z`);
    let guess = utc - offsetMinutes(new Date(utc), timeZone) * 60_000;
    // Once more, for the days the offset changes (summer time).
    guess = utc - offsetMinutes(new Date(guess), timeZone) * 60_000;
    return new Date(guess);
  },
  plusDays: (day, days: number): string =>
    new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10),
  /** 1 Monday to 7 Sunday. */
  weekday: (day): number => ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1,
});
