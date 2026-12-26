// Times as a person reads them: how long is left to answer, when something happened.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface Left {
  text: string;
  tone: "late" | "soon" | "calm";
}

/** The time left before `dueAt`, or by how much it is late. */
export function leftOf(dueAt: string | null, now = Date.now()): Left | null {
  if (dueAt === null) return null;
  const left = Date.parse(dueAt) - now;
  if (left <= -DAY) {
    const days = Math.floor(-left / DAY);
    return { text: `${days} ${days === 1 ? "day" : "days"} late`, tone: "late" };
  }
  if (left <= 0) return { text: "Late", tone: "late" };
  if (left < DAY) {
    const hours = Math.max(1, Math.round(left / HOUR));
    return { text: `${hours} ${hours === 1 ? "hour" : "hours"} left`, tone: "soon" };
  }
  const days = Math.round(left / DAY);
  return { text: `${days} ${days === 1 ? "day" : "days"} left`, tone: "calm" };
}

export function when(at: string, now = Date.now()): string {
  const date = new Date(at);
  const past = now - date.getTime();
  if (past < 60_000) return "Just now";
  if (past < HOUR) return `${Math.floor(past / 60_000)} min ago`;
  if (date.toDateString() === new Date(now).toDateString())
    return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
}

/** A length of time in one word or two: "3 hours", "2 days". */
export function lasts(ms: number): string {
  const hours = Math.max(1, Math.round(ms / HOUR));
  if (hours < 24) return hours === 1 ? "an hour" : `${hours} hours`;
  const days = Math.round(ms / DAY);
  return days === 1 ? "a day" : `${days} days`;
}

/** Today where the person is, as `YYYY-MM-DD`. */
export const today = (now = new Date()): string =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
