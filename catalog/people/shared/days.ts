// Days as `YYYY-MM-DD`, without a time or a zone: what a calendar, a contract and a leave speak in.
const DAY = 86_400_000;

/** Where the company's day starts: nights, first days and last days follow it. */
const ZONE = "Europe/Paris";

export const DAY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The day it is at `now`, in a zone. */
export const dayOf = (now: Date, zone: string = ZONE): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now);

export const addDays = (day: string, n: number): string => iso(at(day) + n * DAY);
export const gap = (from: string, to: string): number => Math.round((at(to) - at(from)) / DAY);
export const isWeekend = (day: string): boolean => [0, 6].includes(new Date(at(day)).getUTCDay());

/** Every day from the first to the last, both in. */
export const daysBetween = (from: string, to: string): string[] =>
  Array.from({ length: Math.max(0, gap(from, to) + 1) }, (_, i) => addDays(from, i));

export const lastOfMonth = (month: string): string => {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return iso(Date.UTC(year, m, 0));
};

/** The month before or after: `2027-01` and -1 give `2026-12`. */
export const addMonths = (month: string, n: number): string => {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return iso(Date.UTC(year, m - 1 + n, 1)).slice(0, 7);
};

export type Region = "france" | "alsace";

/** Easter Sunday (Meeus, Gregorian calendar). */
export function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(Date.UTC(year, month - 1, day));
}

/** The public holidays of a year in France, by day. */
export function holidaysOf(year: number, region: Region = "france"): Record<string, string> {
  const sunday = easter(year);
  return {
    [`${year}-01-01`]: "New Year's Day",
    ...(region === "alsace" ? { [addDays(sunday, -2)]: "Good Friday" } : {}),
    [addDays(sunday, 1)]: "Easter Monday",
    [`${year}-05-01`]: "Labour Day",
    [`${year}-05-08`]: "Victory Day",
    [addDays(sunday, 39)]: "Ascension Day",
    [addDays(sunday, 50)]: "Whit Monday",
    [`${year}-07-14`]: "Bastille Day",
    [`${year}-08-15`]: "Assumption Day",
    [`${year}-11-01`]: "All Saints' Day",
    [`${year}-11-11`]: "Armistice Day",
    [`${year}-12-25`]: "Christmas",
    ...(region === "alsace" ? { [`${year}-12-26`]: "St Stephen's Day" } : {}),
  };
}

export const holidayOn = (day: string, region: Region = "france"): string | undefined =>
  holidaysOf(Number(day.slice(0, 4)), region)[day];

/** A weekend or a public holiday: a day that costs nothing to be away. */
export const isOff = (day: string, region: Region = "france"): boolean =>
  isWeekend(day) || holidayOn(day, region) !== undefined;

/** The days worked from the first to the last, both in. */
export const workedDays = (from: string, to: string, region: Region = "france"): string[] =>
  daysBetween(from, to).filter((day) => !isOff(day, region));
