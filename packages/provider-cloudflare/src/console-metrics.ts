/**
 * The figures of the console, from what each app's host measured of its runs (`admin.metrics.get`).
 * An Organization's totals are the sums of its apps; a median belongs to one app and is never
 * added up. An app that could not be asked is left out, and said, never counted as zero.
 */
import type { MetricsView } from "@stackforge/contracts/host-api";

/** What one app measured over a window; `null` when its host did not answer. */
export interface AppMetrics {
  app: string;
  slug: string;
  metrics: MetricsView | null;
}

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** The runs and errors of every app together. */
export function totalsOf(list: readonly AppMetrics[]): { runs: number; errors: number } {
  let runs = 0;
  let errors = 0;
  for (const { metrics } of list) {
    runs += metrics?.total.runs ?? 0;
    errors += metrics?.total.errors ?? 0;
  }
  return { runs, errors };
}

/** The app that ran the most, when one ran. */
export function busiestOf(list: readonly AppMetrics[]): AppMetrics | undefined {
  return list
    .filter((a) => (a.metrics?.total.runs ?? 0) > 0)
    .toSorted((a, b) => (b.metrics?.total.runs ?? 0) - (a.metrics?.total.runs ?? 0))[0];
}

/** One slice of a window. */
export interface Slice {
  from: number;
  to: number;
  runs: number;
  errors: number;
}

/** `slices` equal parts of the time up to `until`, each with what ran in it. */
export function slicesOf(
  list: readonly AppMetrics[],
  window: { since: number; until: number; slices: number },
): Slice[] {
  const step = (window.until - window.since) / window.slices;
  const out: Slice[] = Array.from({ length: window.slices }, (_, i) => ({
    from: window.since + i * step,
    to: window.since + (i + 1) * step,
    runs: 0,
    errors: 0,
  }));
  for (const { metrics } of list)
    for (const p of metrics?.points ?? []) {
      // The first bucket starts a little before the window: it belongs to its first slice.
      const at = Math.max(0, Math.floor((Date.parse(p.at) - window.since) / step));
      const slice = out[at];
      if (slice === undefined) continue;
      slice.runs += p.runs;
      slice.errors += p.errors;
    }
  return out;
}

/** The last `days` days, the current one included, each from midnight UTC. */
export const daysOf = (list: readonly AppMetrics[], now: number, days: number): Slice[] => {
  const until = (Math.floor(now / DAY) + 1) * DAY;
  return slicesOf(list, { since: until - days * DAY, until, slices: days });
};
