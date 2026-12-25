import { vo, z } from "@stackforge/sdk";

const Figures = z.object({
  /** Tickets opened by customers and by the team. */
  opened: z.int(),
  /** Working minutes before the first answer, the middle one; null without an answer. */
  firstReply: z.number().nullable(),
  /** The share of answers that came in time, 0 to 100; null without an answer. */
  onTime: z.number().nullable(),
  solved: z.int(),
});
type FiguresValue = z.output<typeof Figures>;

export interface Facts {
  opened: readonly Date[];
  solved: readonly Date[];
  answers: readonly { at: Date; waited: number | null; onTime: boolean | null; first: boolean }[];
}

const DAY = 86_400_000;

function middle(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  const high = sorted[half] ?? 0;
  return sorted.length % 2 === 1 ? high : ((sorted[half - 1] ?? 0) + high) / 2;
}

function figures(facts: Facts, from: number, to: number): FiguresValue {
  const within = (d: Date) => d.getTime() >= from && d.getTime() < to;
  const answers = facts.answers.filter((a) => within(a.at));
  const timed = answers.filter((a) => a.onTime !== null);
  const good = timed.filter((a) => a.onTime).length;
  return {
    opened: facts.opened.filter(within).length,
    firstReply: middle(answers.flatMap((a) => (a.first && a.waited !== null ? [a.waited] : []))),
    onTime: timed.length === 0 ? null : (good / timed.length) * 100,
    solved: facts.solved.filter(within).length,
  };
}

/** The figures of a period, day by day, beside those of the period before. */
export const Report = vo(
  "Report",
  z.object({
    now: Figures,
    before: Figures,
    days: z.array(z.object({ at: z.date(), now: Figures, before: Figures })),
  }),
);
export type ReportValue = z.output<typeof Report>;

/** `end` is the last midnight counted: each day runs 24 hours back from it. */
export function reportOf(facts: Facts, end: Date, days: number): ReportValue {
  const last = end.getTime();
  const shift = days * DAY;
  const start = last - shift;
  return {
    now: figures(facts, start, last),
    before: figures(facts, start - shift, start),
    days: Array.from({ length: days }, (_, i) => {
      const from = start + i * DAY;
      return {
        at: new Date(from),
        now: figures(facts, from, from + DAY),
        before: figures(facts, from - shift, from - shift + DAY),
      };
    }),
  };
}
