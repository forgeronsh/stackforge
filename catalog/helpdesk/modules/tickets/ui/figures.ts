// The figures of the reports, as they are written and compared.
import { length } from "../../../shared/ui/time.ts";

export type FigureId = "opened" | "firstReply" | "onTime" | "solved";
export type Values = Record<FigureId, number | null>;

export interface Figure {
  id: FigureId;
  label: string;
  format: (value: number) => string;
  /** A fall is good news: a wait. */
  lowerIsBetter?: boolean;
  /** Neither good nor bad: more tickets says nothing of the team. */
  neutral?: boolean;
}

const count = (v: number) => Math.round(v).toLocaleString("en-US");

export const FIGURES: readonly Figure[] = [
  { id: "opened", label: "New tickets", format: count, neutral: true },
  { id: "firstReply", label: "First reply", format: length, lowerIsBetter: true },
  { id: "onTime", label: "Replied on time", format: (v) => `${Math.round(v)}%` },
  { id: "solved", label: "Solved", format: count },
];

export type Tone = "success" | "danger" | "neutral";

/** How a figure moved since the period before; nothing when there is nothing to compare. */
export function change(
  figure: Figure,
  now: number | null,
  before: number | null,
): { text: string; up: boolean; tone: Tone } | null {
  if (now === null || before === null || before === 0) return null;
  const by = Math.round(((now - before) / before) * 100);
  if (by === 0) return { text: "same", up: true, tone: "neutral" };
  const up = by > 0;
  const good = figure.lowerIsBetter ? !up : up;
  return {
    text: `${up ? "+" : ""}${by}%`,
    up,
    tone: figure.neutral ? "neutral" : good ? "success" : "danger",
  };
}

/** A top for the scale that splits in four round steps. */
export function niceTop(highest: number): number {
  if (highest <= 4) return 4;
  const step = highest / 4;
  const power = 10 ** Math.floor(Math.log10(step));
  return ([1, 2, 2.5, 5, 10].find((k) => k * power >= step) ?? 10) * power * 4;
}
