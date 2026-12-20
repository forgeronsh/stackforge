export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const pad = (n: number) => String(n).padStart(2, "0");

export function toIso(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

export function addDays(iso: string, days: number): string {
  const date = parseIso(iso);
  date.setDate(date.getDate() + days);
  return toIso(date);
}

/** The same day `months` later, kept inside the target month (Jan 31 + 1 → Feb 28). */
export function addMonths(iso: string, months: number): string {
  const date = parseIso(iso);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, last));
  return toIso(date);
}

/** 0 for Monday … 6 for Sunday. */
export const weekday = (iso: string) => (parseIso(iso).getDay() + 6) % 7;

/** The 42 days shown for a month: six weeks from the Monday on or before the 1st. */
export function monthGrid(year: number, month: number): string[] {
  const first = toIso(new Date(year, month, 1));
  const start = addDays(first, -weekday(first));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/** "Nov 18", with the year when it is not `thisYear`. */
export function formatShort(iso: string, thisYear?: number): string {
  const date = parseIso(iso);
  const text = `${MONTHS[date.getMonth()]!.slice(0, 3)} ${date.getDate()}`;
  return thisYear === undefined || date.getFullYear() === thisYear
    ? text
    : `${text}, ${date.getFullYear()}`;
}

/** "Wednesday 18 November 2026": the name of a day for assistive technology. */
export function formatLong(iso: string): string {
  const date = parseIso(iso);
  return `${WEEKDAYS[weekday(iso)]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** "Today · Nov 18", "Yesterday · Nov 17", else "Nov 2": the name of a day over a group of rows. */
export function dayLabel(day: string, today?: string): string {
  if (today && day === today) return `Today · ${formatShort(day)}`;
  if (today && day === addDays(today, -1)) return `Yesterday · ${formatShort(day)}`;
  return formatShort(day, today ? parseIso(today).getFullYear() : undefined);
}

/** Splits a list by the day of each item's stamp (`YYYY-MM-DD…`), keeping order; a run of one day is one group. */
export function groupByDay<T>(
  items: ReadonlyArray<T>,
  stamp: (item: T) => string,
): { day: string; items: T[] }[] {
  const days: { day: string; items: T[] }[] = [];
  for (const item of items) {
    const day = stamp(item).slice(0, 10);
    const last = days[days.length - 1];
    if (last?.day === day) last.items.push(item);
    else days.push({ day, items: [item] });
  }
  return days;
}
