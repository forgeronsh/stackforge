/**
 * Working time: the hours a team is open, in its own time zone, and what "in 4 hours" or "in 2
 * working days" means inside them. Pure functions: an app keeps the hours in a table of its own.
 * `null` in place of the hours means open all the time.
 */
import { z } from "zod";

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const MINUTE = 60_000;
const DAY = 86_400_000;
/** How far ahead an opening is looked for: past it, the hours are taken as never open. */
const HORIZON_DAYS = 3_660;

const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

const time = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, "A time is written 09:30.");
const span = z
  .object({ from: time, to: time })
  .refine((s) => minutesOf(s.from) < minutesOf(s.to), "The end is after the start.");
const daySpans = z
  .array(span)
  .max(6)
  .refine(
    (list) => list.every((s, i) => i === 0 || minutesOf(list[i - 1]!.to) <= minutesOf(s.from)),
    "The hours of a day are in order and do not overlap.",
  );

const knownZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** The hours of a team, as an app stores them. */
export const openingHours = z
  .object({
    timeZone: z.string().max(64).refine(knownZone, "This time zone is not known."),
    /** The hours of each weekday; a day left out is closed. */
    week: z.partialRecord(z.enum(WEEKDAYS), daySpans),
    /** Days closed all day, as 2026-12-25. */
    closed: z.array(z.iso.date()).max(400).default([]),
  })
  .refine(
    (hours) => Object.values(hours.week).some((spans) => (spans?.length ?? 0) > 0),
    "Open at least one day of the week.",
  );
export type OpeningHours = z.infer<typeof openingHours>;

/** A length of working time, as a person says it: "30 minutes", "4 hours", "2 working days". */
export const workingDuration = z
  .string()
  .regex(
    /^[1-9]\d{0,3} (minutes?|hours?|working days?)$/,
    'Write it as "30 minutes", "4 hours" or "2 working days".',
  );

type Length = { minutes: number } | { days: number };

function lengthOf(duration: string | number): Length {
  if (typeof duration === "number") return { minutes: duration };
  const [amount = "", unit = ""] = workingDuration.parse(duration).split(" ");
  if (unit.startsWith("minute")) return { minutes: Number(amount) };
  if (unit.startsWith("hour")) return { minutes: Number(amount) * 60 };
  return { days: Number(amount) };
}

const formats = new Map<string, Intl.DateTimeFormat>();
function formatOf(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formats.set(timeZone, format);
  }
  return format;
}

/** What the clock on the wall reads at `at`, as if that wall were in UTC. */
function wall(at: number, timeZone: string): number {
  const part: Record<string, number> = {};
  for (const { type, value } of formatOf(timeZone).formatToParts(at)) part[type] = Number(value);
  return Date.UTC(
    part.year!,
    part.month! - 1,
    part.day!,
    part.hour!,
    part.minute!,
    part.second!,
    ((at % 1000) + 1000) % 1000,
  );
}

/** The moment the wall reads `local`; an hour skipped in spring gives the moment it was skipped to. */
function momentOf(local: number, timeZone: string): number {
  const first = local - (wall(local, timeZone) - local);
  return local - (wall(first, timeZone) - first);
}

const midnight = (local: number): number => Math.floor(local / DAY) * DAY;

interface Opening {
  from: number;
  to: number;
}

/** The openings of the day that starts at `day` (a local midnight), as moments. */
function openingsOf(day: number, hours: OpeningHours): Opening[] {
  const date = new Date(day);
  if (hours.closed.includes(date.toISOString().slice(0, 10))) return [];
  return (hours.week[WEEKDAYS[date.getUTCDay()]!] ?? []).map((s) => ({
    from: momentOf(day + minutesOf(s.from) * MINUTE, hours.timeZone),
    to: momentOf(day + minutesOf(s.to) * MINUTE, hours.timeZone),
  }));
}

/** Every opening that ends after `from`, day after day. */
function* openingsAfter(from: number, hours: OpeningHours): Generator<Opening & { day: number }> {
  const start = midnight(wall(from, hours.timeZone));
  for (let i = 0; i < HORIZON_DAYS; i++) {
    const day = start + i * DAY;
    for (const opening of openingsOf(day, hours)) if (opening.to > from) yield { ...opening, day };
  }
}

const neverOpen = () => new RangeError("These hours are never open.");

/** Whether the team is open at `at`. */
export function isOpen(at: Date, hours: OpeningHours | null): boolean {
  if (hours === null) return true;
  const day = midnight(wall(at.getTime(), hours.timeZone));
  return openingsOf(day, hours).some((o) => o.from <= at.getTime() && at.getTime() < o.to);
}

/** The first moment the team is open, from `at` on: `at` itself while it is open. */
export function nextOpening(at: Date, hours: OpeningHours | null): Date {
  if (hours === null) return at;
  for (const opening of openingsAfter(at.getTime(), hours)) {
    return new Date(Math.max(opening.from, at.getTime()));
  }
  throw neverOpen();
}

function addMinutes(from: number, minutes: number, hours: OpeningHours): number {
  let left = minutes * MINUTE;
  for (const opening of openingsAfter(from, hours)) {
    const start = Math.max(opening.from, from);
    if (start + left <= opening.to) return start + left;
    left -= opening.to - start;
  }
  throw neverOpen();
}

/** The same time of day, `days` open days later; the closing time when that day closes before. */
function addDays(from: number, days: number, hours: OpeningHours): number {
  const start = nextOpening(new Date(from), hours).getTime();
  const local = wall(start, hours.timeZone);
  const timeOfDay = local - midnight(local);
  let left = days;
  for (let i = 1; i < HORIZON_DAYS; i++) {
    const day = midnight(local) + i * DAY;
    const openings = openingsOf(day, hours);
    if (openings.length === 0 || --left > 0) continue;
    const wanted = momentOf(day + timeOfDay, hours.timeZone);
    const open = openings.find((o) => wanted <= o.to);
    return open ? Math.max(open.from, wanted) : openings.at(-1)!.to;
  }
  throw neverOpen();
}

/**
 * `from` plus a length of working time: minutes as a number, or "4 hours", "2 working days".
 * Time outside the hours does not count: 4 hours from Friday 16:00, closing at 18:00, is Monday.
 */
export function addWorking(
  from: Date,
  duration: string | number,
  hours: OpeningHours | null,
): Date {
  const length = lengthOf(duration);
  const at = from.getTime();
  if (hours === null) {
    return new Date(at + ("days" in length ? length.days * DAY : length.minutes * MINUTE));
  }
  return new Date(
    "days" in length ? addDays(at, length.days, hours) : addMinutes(at, length.minutes, hours),
  );
}

/** The working minutes from `from` to `to`; negative when `to` comes first. */
export function workingBetween(from: Date, to: Date, hours: OpeningHours | null): number {
  const [a, b] = [from.getTime(), to.getTime()];
  if (b < a) return -workingBetween(to, from, hours);
  if (hours === null) return (b - a) / MINUTE;
  let total = 0;
  for (const opening of openingsAfter(a, hours)) {
    if (opening.from >= b) break;
    total += Math.min(opening.to, b) - Math.max(opening.from, a);
  }
  return total / MINUTE;
}
