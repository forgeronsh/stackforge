import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

/**
 * Where a step stands. `done` and `declined` are decided, `current` waits on someone now, `todo`
 * comes later, `skipped` was passed over by a rule.
 */
export type TimelineState = "done" | "current" | "todo" | "declined" | "skipped";

const SAID: Record<TimelineState, string> = {
  done: "done",
  current: "in progress",
  todo: "to come",
  declined: "declined",
  skipped: "skipped",
};

// The marks of the nodes, drawn on an 8 by 8 pixel grid like the rest of the kit's glyphs.
const MARKS: Partial<Record<TimelineState, ReadonlyArray<string>>> = {
  done: [
    "........",
    ".......#",
    "......##",
    ".#...##.",
    ".##.##..",
    "..###...",
    "...#....",
    "........",
  ],
  declined: [
    "........",
    ".#....#.",
    "..#..#..",
    "...##...",
    "...##...",
    "..#..#..",
    ".#....#.",
    "........",
  ],
  skipped: [
    "........",
    "........",
    "........",
    ".######.",
    ".######.",
    "........",
    "........",
    "........",
  ],
};

/** The SVG path of a pixel bitmap: one unit square per `#`. */
function pixelPath(rows: ReadonlyArray<string>): string {
  return rows
    .flatMap((row, y) => [...row].map((c, x) => (c === "#" ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
}

function Mark({ state }: { state: TimelineState }) {
  const rows = MARKS[state];
  if (!rows) return null;
  return (
    <svg viewBox="0 0 8 8" width="8" height="8" shapeRendering="crispEdges" aria-hidden="true">
      <path d={pixelPath(rows)} fill="currentColor" />
    </svg>
  );
}

export interface TimelineProps extends Omit<HTMLAttributes<HTMLOListElement>, "className"> {
  /** Tighter steps, for a side panel or a card. */
  compact?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * A vertical run of steps: a square node per step joined by a rule, solid where the run went,
 * dotted where it has yet to go. For an approval circuit, a deployment, a hiring process.
 */
export function Timeline({ compact, className, children, ...rest }: TimelineProps) {
  return (
    <ol
      data-slot="timeline"
      {...rest}
      className={cx("fg-timeline", compact && "fg-timeline-compact", className)}
    >
      {children}
    </ol>
  );
}

export interface TimelineItemProps extends Omit<
  HTMLAttributes<HTMLLIElement>,
  "className" | "title"
> {
  state: TimelineState;
  /** The name of the step, in a word or two: "Manager", "Finance and IT". */
  title: ReactNode;
  /** Small things on the title line: a rule ("One is enough"), a due date. */
  meta?: ReactNode;
  /** The detail under the title: who decided, a note, parallel lanes. */
  children?: ReactNode;
  className?: string;
}

/** One step of a `Timeline`. */
export function TimelineItem({
  state,
  title,
  meta,
  children,
  className,
  ...rest
}: TimelineItemProps) {
  return (
    <li
      data-slot="timeline-item"
      data-state={state}
      aria-current={state === "current" ? "step" : undefined}
      {...rest}
      className={cx("fg-tl-item", className)}
    >
      <span className="fg-tl-node">
        <Mark state={state} />
        <span className="fg-sr">{SAID[state]}</span>
      </span>
      <div className="fg-tl-body">
        <div className="fg-tl-head">
          <b>{title}</b>
          {meta}
        </div>
        {children}
      </div>
    </li>
  );
}

export interface TimelineLaneProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "className" | "title"
> {
  state: TimelineState;
  title: ReactNode;
  children?: ReactNode;
  className?: string;
}

/** Steps that run at the same time, side by side inside one `TimelineItem`. */
export function TimelineLanes({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div data-slot="timeline-lanes" {...rest} className={cx("fg-tl-lanes", className)} />;
}

/** One lane of `TimelineLanes`: its own small node, title and detail. */
export function TimelineLane({ state, title, children, className, ...rest }: TimelineLaneProps) {
  return (
    <div
      data-slot="timeline-lane"
      data-state={state}
      {...rest}
      className={cx("fg-tl-lane", className)}
    >
      <div className="fg-tl-head">
        <span className="fg-tl-node">
          <Mark state={state} />
          <span className="fg-sr">{SAID[state]}</span>
        </span>
        <b>{title}</b>
      </div>
      {children}
    </div>
  );
}

export interface TimelinePipsProps extends Omit<
  HTMLAttributes<HTMLSpanElement>,
  "className" | "children"
> {
  /** The state of each step, in order. */
  states: ReadonlyArray<TimelineState>;
  className?: string;
}

/** A whole timeline in a row of a list: one short bar per step, filled as the run goes. */
export function TimelinePips({ states, className, ...rest }: TimelinePipsProps) {
  return (
    <span
      data-slot="timeline-pips"
      role="img"
      aria-label={pipsLabel(states)}
      {...rest}
      className={cx("fg-tl-pips", className)}
    >
      {states.map((s, i) => (
        <i key={i} data-state={s} />
      ))}
    </span>
  );
}

/** "2 of 4 steps done", and the refusal when there is one. */
function pipsLabel(states: ReadonlyArray<TimelineState>): string {
  const counted = states.filter((s) => s !== "skipped");
  const done = counted.filter((s) => s === "done").length;
  const base = `${done} of ${counted.length} steps done`;
  return states.includes("declined") ? `${base}, one declined` : base;
}
