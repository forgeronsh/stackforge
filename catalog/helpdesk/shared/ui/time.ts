// Times as the desk writes them: how long is left to answer, when a message came, when a snoozed
// ticket comes back. All in the time of the person's own computer.
const MINUTE = 60_000;
const DAY = 86_400_000;

const clock = (d: Date): string => `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
const weekday = (d: Date): string => d.toLocaleDateString("en-US", { weekday: "short" });
const midnight = (d: Date): number =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
/** How many nights from one day to the other: 0 the same day, 1 tomorrow. */
const nights = (from: Date, to: Date): number => Math.round((midnight(to) - midnight(from)) / DAY);

const day = (d: Date, now: Date): string =>
  d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });

/** A length in minutes: "48 min", "1 h 05", "3 days". */
export function length(minutes: number): string {
  const all = Math.round(minutes);
  if (all < 60) return `${all} min`;
  if (all >= 48 * 60) return `${Math.floor(all / (24 * 60))} days`;
  const rest = all % 60;
  return rest === 0
    ? `${all / 60} h`
    : `${Math.floor(all / 60)} h ${String(rest).padStart(2, "0")}`;
}

export type Haste = "late" | "soon" | "ok";

/** The time left to answer: a length today, a moment later on. */
export function left(due: Date, now: Date): { text: string; haste: Haste } {
  const minutes = Math.floor((due.getTime() - now.getTime()) / MINUTE);
  if (minutes < 0) return { text: `${length(-minutes)} late`, haste: "late" };
  if (minutes <= 60) return { text: length(minutes), haste: "soon" };
  if (nights(now, due) === 0) return { text: length(minutes), haste: "ok" };
  return { text: moment(due, now), haste: "ok" };
}

/** A moment to come: "14:00", "tomorrow 9:00", "Mon 9:00", "Jan 12, 9:00". */
export function moment(at: Date, now: Date): string {
  const ahead = nights(now, at);
  if (ahead === 0) return clock(at);
  if (ahead === 1) return `tomorrow ${clock(at)}`;
  return ahead > 1 && ahead < 7 ? `${weekday(at)} ${clock(at)}` : `${day(at, now)}, ${clock(at)}`;
}

/** When something happened, in a conversation: "9:12", "Yesterday 9:12", "Dec 9, 9:12". */
export function stamp(at: Date, now: Date): string {
  const ago = nights(at, now);
  if (ago <= 0) return clock(at);
  return `${ago === 1 ? "Yesterday" : `${day(at, now)},`} ${clock(at)}`;
}

/** The same in a list, shorter: "9:12", "Yesterday", "Dec 9". */
export function since(at: Date, now: Date): string {
  const ago = nights(at, now);
  if (ago <= 0) return clock(at);
  return ago === 1 ? "Yesterday" : day(at, now);
}

export const GROUPS = ["Late", "Due within the hour", "Later today", "Later", "Answered"] as const;
export type Group = (typeof GROUPS)[number];

/** Where a ticket stands in the queue. */
export function groupOf(due: Date | null, now: Date): Group {
  if (due === null) return "Answered";
  const { haste } = left(due, now);
  if (haste === "late") return "Late";
  if (haste === "soon") return "Due within the hour";
  return nights(now, due) === 0 ? "Later today" : "Later";
}

const at = (now: Date, days: number, hour: number): Date =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);

export const tomorrowMorning = (now: Date): Date => at(now, 1, 9);

/** When a ticket can come back, those already past left out. */
export function snoozes(now: Date): Array<{ label: string; hint: string; until: Date }> {
  const monday = at(now, (8 - now.getDay()) % 7 || 7, 9);
  const tomorrow = tomorrowMorning(now);
  return [
    { label: "This afternoon", until: at(now, 0, 14) },
    { label: "Tomorrow", until: tomorrow },
    { label: "Next week", until: monday },
  ]
    .filter((x) => x.until.getTime() - now.getTime() > 30 * MINUTE)
    .filter((x) => x.label !== "Next week" || monday.getTime() !== tomorrow.getTime())
    .map((x) => ({
      ...x,
      hint: x.label === "This afternoon" ? clock(x.until) : `${weekday(x.until)} ${clock(x.until)}`,
    }));
}
