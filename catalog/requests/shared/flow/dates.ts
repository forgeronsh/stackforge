// Days as people count them at work: Monday to Friday. Dates are `YYYY-MM-DD`.
const DAY = 86_400_000;
const weekend = (at: number): boolean => [0, 6].includes(new Date(at).getUTCDay());

/** The working days from one date to another, both included. */
export function workdays(from: string, to: string): number {
  let count = 0;
  for (let at = Date.parse(from); at <= Date.parse(to); at += DAY) if (!weekend(at)) count += 1;
  return count;
}

/** The next `count` working days from `from`, that day included when it is one. */
export function nextWorkdays(from: string, count: number): string[] {
  const out: string[] = [];
  for (let at = Date.parse(from); out.length < count; at += DAY)
    if (!weekend(at)) out.push(new Date(at).toISOString().slice(0, 10));
  return out;
}

/** `at` plus this many working hours or days: the weekend does not count. */
export function addWorking(at: Date, span: { hours: number } | { days: number }): Date {
  let time = at.getTime();
  if ("hours" in span) time += span.hours * 3_600_000;
  else
    for (let left = span.days; left > 0;) {
      time += DAY;
      if (!weekend(time)) left -= 1;
    }
  while (weekend(time)) time += DAY;
  return new Date(time);
}

const MONTH_DAY = { month: "short", day: "numeric", timeZone: "UTC" } as const;
export const day = (iso: string): string => new Date(iso).toLocaleDateString("en-US", MONTH_DAY);
export const period = (from: string, to: string): string =>
  from === to ? day(from) : `${day(from)} to ${day(to)}`;
