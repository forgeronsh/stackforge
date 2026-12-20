import type { HTMLAttributes } from "react";
import { cx } from "./cx";

/** The heights of `count` bars, in px, the same for the same seed. */
export function waveBars(count: number, seed = 1): number[] {
  let s = seed * 9973;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const env = 0.35 + 0.65 * Math.abs(Math.sin(i * 0.31 + (s % 7)));
    out.push(Math.max(3, Math.round((6 + (s % 20)) * env)));
  }
  return out;
}

export interface WaveformProps extends Omit<
  HTMLAttributes<HTMLSpanElement>,
  "className" | "children"
> {
  /** How many bars. */
  bars?: number;
  /** Picks the shape. */
  seed?: number;
  /** How many bars are played: solid ink; the rest stay dithered. */
  played?: number;
  className?: string;
}

/** A waveform of 2px bars: played ones in ink, the rest dithered. Decorative. */
export function Waveform({ bars = 48, seed = 1, played = 0, className, ...rest }: WaveformProps) {
  return (
    <span aria-hidden="true" data-slot="waveform" {...rest} className={cx("fg-wave", className)}>
      {waveBars(bars, seed).map((h, i) => (
        <i key={i} className={i < played ? "fg-on" : undefined} style={{ height: h }} />
      ))}
    </span>
  );
}
