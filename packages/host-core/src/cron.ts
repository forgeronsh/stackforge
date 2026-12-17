/**
 * Five-field crons (`manifest.jobs[].cron`) in a time zone, as sf-jobs reads them: minute, hour,
 * day of month, month, day of week. Lists, ranges, steps and three-letter names; when both the
 * day of month and the day of week are restricted, either one matching is enough (as cron does).
 * Wall times come from `Intl`: a time skipped by a clock change fires after it, a repeated one
 * fires once, the first time.
 */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MINUTE = 60_000;
const DAY = 86_400_000;

export class CronError extends Error {
  constructor(expression: string, reason: string) {
    super(`cron \`${expression}\`: ${reason}`);
    this.name = "CronError";
  }
}

function value(text: string, names: string[], offset: number): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  const i = names.indexOf(text.toLowerCase());
  return i < 0 ? null : i + offset;
}

/** One field: the allowed values in `min..=max`. */
function field(text: string, min: number, max: number, names: string[], offset: number) {
  const allowed = new Set<number>();
  for (const part of text.split(",")) {
    const [range = "", stepText] = part.split("/", 2) as [string, string | undefined];
    const step = stepText === undefined ? 1 : /^\d+$/.test(stepText) ? Number(stepText) : 0;
    if (step <= 0) throw new Error(`bad step in \`${part}\``);
    let from: number;
    let to: number;
    if (range === "*") [from, to] = [min, max];
    else if (range.includes("-")) {
      const [a = "", b = ""] = range.split("-", 2);
      const va = value(a, names, offset);
      const vb = value(b, names, offset);
      if (va === null) throw new Error(`bad value \`${a}\``);
      if (vb === null) throw new Error(`bad value \`${b}\``);
      [from, to] = [va, vb];
    } else {
      const va = value(range, names, offset);
      if (va === null) throw new Error(`bad value \`${range}\``);
      // `5/15` means from 5 to the end, every 15.
      [from, to] = [va, stepText === undefined ? va : max];
    }
    if (from < min || to > max || from > to)
      throw new Error(`\`${part}\` is outside ${min}-${max}`);
    for (let v = from; v <= to; v += step) allowed.add(v);
  }
  return allowed;
}

/** The offset of a time zone at an instant, in milliseconds (Paris in winter: +3 600 000). */
function offsetAt(zone: Intl.DateTimeFormat, at: number): number {
  const parts = Object.fromEntries(
    zone.formatToParts(new Date(at)).map((p) => [p.type, p.value] as const),
  );
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return wall - (at - (at % 1000));
}

/** The instant of a wall time (given as if it were UTC) in a zone. */
function instantOf(zone: Intl.DateTimeFormat, wall: number): number {
  const before = offsetAt(zone, wall - DAY);
  const after = offsetAt(zone, wall + DAY);
  const fits = [wall - before, wall - after].filter((at) => wall - offsetAt(zone, at) === at);
  // Repeated (autumn): the first one. Skipped (spring): later by the length of the gap.
  return fits.length > 0 ? Math.min(...fits) : wall - before;
}

export class Cron {
  readonly #minutes: Set<number>;
  readonly #hours: Set<number>;
  readonly #days: Set<number>;
  readonly #months: Set<number>;
  readonly #weekdays: Set<number>;
  readonly #daysRestricted: boolean;
  readonly #weekdaysRestricted: boolean;

  private constructor(fields: string[]) {
    const [minute = "", hour = "", day = "", month = "", weekday = ""] = fields;
    this.#minutes = field(minute, 0, 59, [], 0);
    this.#hours = field(hour, 0, 23, [], 0);
    this.#days = field(day, 1, 31, [], 0);
    this.#months = field(month, 1, 12, MONTHS, 1);
    this.#weekdays = field(weekday, 0, 7, WEEKDAYS, 0);
    // 7 is Sunday too.
    if (this.#weekdays.has(7)) this.#weekdays.add(0);
    this.#daysRestricted = day !== "*";
    this.#weekdaysRestricted = weekday !== "*";
  }

  /** Reads a five-field cron; throws a CronError when it is not one. */
  static parse(expression: string): Cron {
    const fields = expression.trim().split(/\s+/);
    if (fields.length !== 5) throw new CronError(expression, "a cron has five fields");
    try {
      return new Cron(fields);
    } catch (error) {
      throw new CronError(expression, error instanceof Error ? error.message : String(error));
    }
  }

  #dayMatches(wall: Date): boolean {
    const day = this.#days.has(wall.getUTCDate());
    const weekday = this.#weekdays.has(wall.getUTCDay());
    if (this.#daysRestricted && this.#weekdaysRestricted) return day || weekday;
    if (this.#daysRestricted) return day;
    if (this.#weekdaysRestricted) return weekday;
    return true;
  }

  /** The first time strictly after `after` when the cron fires in `timeZone`, within 5 years. */
  nextAfter(after: Date, timeZone: string): Date | null {
    const zone = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    const start = after.getTime();
    // Wall times are kept as UTC dates: their fields are the fields of the zone.
    const startWall = start + offsetAt(zone, start);
    let at = startWall - (startWall % MINUTE) + MINUTE;
    const limit = new Date(startWall);
    limit.setUTCFullYear(limit.getUTCFullYear() + 5);
    while (at < limit.getTime()) {
      const wall = new Date(at);
      if (!this.#months.has(wall.getUTCMonth() + 1)) {
        at = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + 1, 1);
        continue;
      }
      if (!this.#dayMatches(wall)) {
        at = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + 1);
        continue;
      }
      if (!this.#hours.has(wall.getUTCHours())) {
        at = Date.UTC(
          wall.getUTCFullYear(),
          wall.getUTCMonth(),
          wall.getUTCDate(),
          wall.getUTCHours() + 1,
        );
        continue;
      }
      if (!this.#minutes.has(wall.getUTCMinutes())) {
        at += MINUTE;
        continue;
      }
      const fire = instantOf(zone, at);
      if (fire > start) return new Date(fire);
      at += MINUTE;
    }
    return null;
  }
}
