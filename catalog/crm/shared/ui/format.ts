// How the pages write amounts, days and moments.
import { dayIn, daysBetween } from "../domain/day.ts";

/** `€` for EUR; a currency with no sign of its own gives its code. */
export const symbolOf = (currency: string): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
    .formatToParts(0)
    .find((part) => part.type === "currency")?.value ?? currency;

export function money(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

const words = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(
    new Date(`${iso}T00:00:00Z`),
  );

/** `Today`, `Jan 15`, and the year when it is another one and far. */
export function dayText(day: string | null, today: string): string {
  if (day === null) return "No date";
  const away = daysBetween(today, day);
  if (away === 0) return "Today";
  if (away === 1) return "Tomorrow";
  if (away === -1) return "Yesterday";
  const near = day.slice(0, 4) === today.slice(0, 4) || (away > 0 && away < 200);
  return words(day, { month: "short", day: "numeric", ...(near ? {} : { year: "numeric" }) });
}

/** The same inside a sentence: `today`, `Dec 18`. */
export const inText = (day: string | null, today: string): string =>
  dayText(day, today).replace(/^(To|Yes)/, (start) => start.toLowerCase());

/** `2026-10` is `Oct`. */
export const monthText = (month: string): string => words(`${month}-01`, { month: "short" });
/** `2026-Q4` is `Q4 2026`. */
export const quarterText = (quarter: string): string => quarter.split("-").reverse().join(" ");

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** The day of a moment, where the person is. */
export const dayOf = (moment: string): string => dayIn(new Date(moment), zone);

/** How long ago the last exchange was. */
export function agoText(moment: string | null, today: string): string {
  if (moment === null) return "Never";
  const days = daysBetween(dayOf(moment), today);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  if (days < 365) return `${Math.round(days / 30)} months ago`;
  return days < 700 ? "A year ago" : `${Math.round(days / 365)} years ago`;
}

/** `Today, 11:20`; the hour matters only for the last days. */
export function whenText(moment: string, today: string): string {
  const day = dayOf(moment);
  const text = dayText(day, today);
  if (daysBetween(day, today) > 1) return text;
  const hour = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `${text}, ${hour.format(new Date(moment))}`;
}

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
