// Dates in words, short: what a row of a list has room for.
const day = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** How many midnights ago. */
const daysAgo = (at: string | Date, now = new Date()): number =>
  Math.round((day(now) - day(new Date(at))) / 86_400_000);

export function shortDay(at: string | Date, now = new Date()): string {
  const date = new Date(at);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

export const clock = (at: string | Date): string =>
  new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** `Just now`, `12 min ago`, `09:40`, `Yesterday`, `Dec 12`. */
export function ago(at: string | Date, now = new Date()): string {
  const minutes = Math.floor((now.getTime() - new Date(at).getTime()) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const days = daysAgo(at, now);
  return days === 0 ? clock(at) : days === 1 ? "Yesterday" : shortDay(at, now);
}

/** `Today`, `Yesterday`, `Dec 12`: the head of a group. */
export function dayName(at: string | Date, now = new Date()): string {
  const days = daysAgo(at, now);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : shortDay(at, now);
}

/** A day without an hour (`2027-01-20`), read where the person is. */
export const calendarDay = (iso: string, now = new Date()): string =>
  shortDay(`${iso}T12:00:00`, now);
