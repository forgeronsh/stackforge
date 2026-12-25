// Days as people say them: `2026-12-17`, without a time, and the quarters and months they fall in.
import { z } from "@stackforge/sdk";

export const Day = z.iso.date();

const DAY = 86_400_000;
const utc = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const iso = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** The day it is at this moment, where the person is. */
export function dayIn(at: Date, timeZone: string | null): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone ?? "Europe/Paris" }).format(at);
}

export const plusDays = (day: string, n: number): string => iso(utc(day) + n * DAY);

/** Whole days from `from` to `to`; negative when `to` comes first. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((utc(to) - utc(from)) / DAY);

/** `2026-Q4`. */
export const quarterOf = (day: string): string =>
  `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;

const two = (n: number): string => String(n).padStart(2, "0");

/** The months of a quarter, or of a year: `["2026-10", "2026-11", "2026-12"]`. */
export function monthsOf(period: string): string[] {
  const [year, quarter] = period.split("-Q") as [string, string | undefined];
  const first = quarter === undefined ? 1 : (Number(quarter) - 1) * 3 + 1;
  return Array.from(
    { length: quarter === undefined ? 12 : 3 },
    (_, i) => `${year}-${two(first + i)}`,
  );
}

/** The first day of a quarter, a year or a month. */
export const firstDay = (period: string): string =>
  period.includes("Q") || period.length === 4 ? `${monthsOf(period)[0]!}-01` : `${period}-01`;

/** The first day of the month `n` months after the one of `day`. */
export function monthStart(day: string, n = 0): string {
  const months = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + n;
  return `${Math.floor(months / 12)}-${two((months % 12) + 1)}-01`;
}

export const nextQuarter = (quarter: string): string => quarterOf(monthStart(firstDay(quarter), 3));
