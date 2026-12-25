// Where projects sit on a timeline: the months it covers, and each bar in per cent of it.
export interface Dated {
  startDate: string | null;
  targetDate: string | null;
}

const month = (day: string, more: number) =>
  new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + more, 1))
    .toISOString()
    .slice(0, 10);

/** The first days of the months to draw, and after them the day the timeline ends. */
export function months(items: readonly Dated[], today: string): string[] {
  const days = [today, ...items.flatMap((i) => [i.startDate, i.targetDate])]
    .filter((d): d is string => d !== null)
    .sort();
  const all = [month(days[0]!, 0)];
  // Six months at least, so that a bar has room; four years at most, so that a month has some.
  while ((all.at(-1)! <= days.at(-1)! || all.length <= 6) && all.length <= 48)
    all.push(month(all.at(-1)!, 1));
  return all;
}

/** Where a day falls between the first and the last, in per cent. */
export function place(day: string, all: readonly string[]): number {
  const from = Date.parse(all[0]!);
  const share = (Date.parse(day) - from) / (Date.parse(all.at(-1)!) - from);
  return Math.round(Math.min(1, Math.max(0, share)) * 1000) / 10;
}

/** The bar of a project; one date alone makes a short bar that ends, or starts, there. */
export function bar(item: Dated, all: readonly string[]): { left: number; width: number } | null {
  const { startDate, targetDate } = item;
  if (startDate === null && targetDate === null) return null;
  const left =
    startDate === null ? Math.max(0, place(targetDate!, all) - 4) : place(startDate, all);
  const right = targetDate === null ? Math.min(100, left + 4) : place(targetDate, all);
  return { left, width: Math.max(1, Math.round((right - left) * 10) / 10) };
}
