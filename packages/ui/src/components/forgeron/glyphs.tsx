import type { SVGAttributes } from "react";
import { cx } from "./cx";
import { motionPath, useGlyphMotion, type GlyphMotionSpec } from "./glyph-motion";

type Cell = "#" | "o" | "";
type Rows = ReadonlyArray<string>;

function grid(fn: (x: number, y: number) => Cell): Rows {
  const rows: string[] = [];
  for (let y = 0; y < 12; y++) {
    let row = "";
    for (let x = 0; x < 12; x++) row += fn(x, y) || ".";
    rows.push(row);
  }
  return rows;
}

const box = (x: number, y: number) => x >= 1 && x <= 10 && y >= 1 && y <= 10;

export type StatusKind = "backlog" | "todo" | "progress" | "review" | "done" | "canceled";

/** Trame's status glyphs (apps/trame-tickets, symbols s-*), as drawn there. */
const STATUS: Record<StatusKind, Rows> = {
  backlog: [
    "....####....",
    "..#......#..",
    ".#........#.",
    "............",
    "#..........#",
    "#..........#",
    "#..........#",
    "#..........#",
    "............",
    ".#........#.",
    "..#......#..",
    "....####....",
  ],
  todo: [
    "....####....",
    "..##....##..",
    ".#........#.",
    ".#........#.",
    "#..........#",
    "#..........#",
    "#..........#",
    "#..........#",
    ".#........#.",
    ".#........#.",
    "..##....##..",
    "....####....",
  ],
  progress: [
    "....####....",
    "..##..####..",
    ".#....#####.",
    ".#....#####.",
    "#.....######",
    "#.....######",
    "#.....######",
    "#.....######",
    ".#....#####.",
    ".#....#####.",
    "..##..####..",
    "....####....",
  ],
  // In review: three quarters filled (Linear's progression, in pixels): half for in progress, three
  // quarters for in review, full with its tick for done.
  review: [
    "....####....",
    "..##..####..",
    ".#....#####.",
    ".#....#####.",
    "#.....######",
    "#.....######",
    "############",
    "############",
    ".##########.",
    ".##########.",
    "..########..",
    "....####....",
  ],
  done: [
    "....####....",
    "..########..",
    ".##########.",
    ".##########.",
    "########..##",
    "#######..###",
    "##..##..####",
    "###....#####",
    ".###..#####.",
    ".##########.",
    "..########..",
    "....####....",
  ],
  // Canceled: the same disc as done, a cross through it.
  canceled: [
    "....####....",
    "..########..",
    ".##########.",
    ".##.####.##.",
    "####.##.####",
    "#####..#####",
    "#####..#####",
    "####.##.####",
    ".##.####.##.",
    ".##########.",
    "..########..",
    "....####....",
  ],
};

/** 0 no priority, 1 urgent, 2 high, 3 medium, 4 low. */
export type PriorityLevel = 0 | 1 | 2 | 3 | 4;

/** Trame's priority glyphs (symbols p-*): signal bars, urgent a filled square with a mark. */
const PRIORITY: Record<PriorityLevel, Rows> = {
  0: [
    "............",
    "............",
    "............",
    "............",
    "............",
    ".##..##..##.",
    ".##..##..##.",
    "............",
    "............",
    "............",
    "............",
    "............",
  ],
  1: [
    "............",
    "..########..",
    ".##########.",
    ".####..####.",
    ".####..####.",
    ".####..####.",
    ".####..####.",
    ".##########.",
    ".####..####.",
    ".##########.",
    "..########..",
    "............",
  ],
  2: [
    "............",
    "............",
    "..........#.",
    "..........#.",
    ".......#..#.",
    ".......#..#.",
    "....#..#..#.",
    "....#..#..#.",
    ".#..#..#..#.",
    ".#..#..#..#.",
    "............",
    "............",
  ],
  3: [
    "............",
    "............",
    "..........o.",
    "..........o.",
    ".......#..o.",
    ".......#..o.",
    "....#..#..o.",
    "....#..#..o.",
    ".#..#..#..o.",
    ".#..#..#..o.",
    "............",
    "............",
  ],
  4: [
    "............",
    "............",
    "..........o.",
    "..........o.",
    ".......o..o.",
    ".......o..o.",
    "....o..o..o.",
    "....o..o..o.",
    ".#..o..o..o.",
    ".#..o..o..o.",
    "............",
    "............",
  ],
};

/** 0 none, then XS to XL: a square that grows from the bottom left. */
export type SizeLevel = 0 | 1 | 2 | 3 | 4 | 5;

/** Linear's estimate triangle, in pixels: apex up, base down; the size fills it from the base. */
const inTri = (x: number, y: number) =>
  y >= 1 && y <= 10 && Math.abs(x - 5.5) <= 0.5 + (y - 1) * 0.5;
const triEdge = (x: number, y: number) =>
  inTri(x, y) && (!inTri(x - 1, y) || !inTri(x + 1, y) || !inTri(x, y - 1) || !inTri(x, y + 1));
const triangle = (level: number): Rows =>
  grid((x, y) => {
    if (!inTri(x, y)) return "";
    // no estimate: the outline dotted, the same on both sides
    if (level === 0) return triEdge(x, y) && (y + Math.min(x, 11 - x)) % 2 === 0 ? "o" : "";
    if (y >= 11 - level * 2) return "#";
    return triEdge(x, y) ? "o" : "";
  });

const SIZE: Record<SizeLevel, Rows> = {
  0: triangle(0),
  1: triangle(1),
  2: triangle(2),
  3: triangle(3),
  4: triangle(4),
  5: triangle(5),
};

/** A quarter: four cells, the one of the quarter filled. */
const quarter = (q: 1 | 2 | 3 | 4) =>
  grid((x, y) => {
    if (!box(x, y)) return "";
    const col = x <= 5 ? 0 : 1;
    const row = y <= 5 ? 0 : 1;
    if (x === 5 || x === 6 || y === 5 || y === 6) return "";
    return row * 2 + col + 1 === q ? "#" : "o";
  });

function path(rows: Rows, mark: "#" | "o"): string {
  let d = "";
  rows.forEach((row, y) => {
    for (let x = 0; x < 12; x++) if (row[x] === mark) d += `M${x} ${y}h1v1h-1z`;
  });
  return d;
}

function Glyph({ rows, className, size = 12, ...rest }: { rows: Rows } & GlyphProps) {
  const secondary = path(rows, "o");
  return (
    <svg
      data-slot="glyph"
      {...rest}
      className={cx("fg-glyph", className)}
      viewBox="0 0 12 12"
      width={size}
      height={size}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <path fill="currentColor" d={path(rows, "#")} />
      {secondary ? <path fill="currentColor" opacity={0.38} d={secondary} /> : null}
    </svg>
  );
}

export interface GlyphProps extends Omit<SVGAttributes<SVGSVGElement>, "className" | "children"> {
  size?: number;
  className?: string;
}

type Cells = Array<readonly [number, number]>;

/** The pixels of done's tick: holes in done's disc that the other discs fill. */
const isTick = (x: number, y: number) =>
  STATUS.done[y]?.[x] === "." && STATUS.review[y]?.[x] === "#";

/** Where a pixel sits clockwise from twelve o'clock, 0 to 1: fills sweep with it, unfills against it. */
const turn = (x: number, y: number) => {
  const a = Math.atan2(x - 5.5, -(y - 5.5)) / (Math.PI * 2);
  return a < 0 ? a + 1 : a;
};

function chunks<T>(list: T[], parts: number): T[][] {
  const size = Math.max(1, Math.ceil(list.length / parts));
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const weight = (c: string | undefined) => (c === "#" ? 2 : c === "o" ? 1 : 0);

/** The cells that differ between two drawings, split into those that go darker and those that light up. */
function diff(from: Rows, to: Rows): { out: Cells; into: Cells } {
  const out: Cells = [];
  const into: Cells = [];
  for (let y = 0; y < 12; y++)
    for (let x = 0; x < 12; x++) {
      const a = from[y]?.[x];
      const b = to[y]?.[x];
      if (a === b) continue;
      (weight(b) < weight(a) ? out : into).push([x, y]);
    }
  return { out, into };
}

/** Applies ordered groups of cells to `from`, one frame per group, ending exactly on `to`. */
function play(from: Rows, to: Rows, groups: Cells[]): Rows[] {
  const grid = from.map((row) => row.padEnd(12, ".").split(""));
  const frames: Rows[] = [];
  for (const group of groups) {
    if (group.length === 0) continue;
    for (const [x, y] of group) {
      const row = grid[y];
      if (row) row[x] = to[y]?.[x] ?? ".";
    }
    frames.push(grid.map((row) => row.join("")));
  }
  const end = frames.at(-1);
  if (!end || end.join("") !== to.map((r) => r.padEnd(12, ".")).join("")) frames.push(to);
  return frames;
}

/**
 * The frames between two drawings of the same glyph, pixel art in steps: the pixels that go out
 * leave from the top, those that come in arrive from the base, left to right, in `parts` steps.
 * The last frame is `to`.
 */
export function sweepFrames(from: Rows, to: Rows, parts = 3): Rows[] {
  const { out, into } = diff(from, to);
  out.sort((p, q) => p[1] - q[1] || q[0] - p[0]);
  into.sort((p, q) => q[1] - p[1] || p[0] - q[0]);
  return play(from, to, [...chunks(out, parts), ...chunks(into, parts)]);
}

/** The cells of done's tick. */
const TICK: Cells = [];
for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) if (isTick(x, y)) TICK.push([x, y]);

/** Done's disc with its tick filled in: the shape between done and every other status. */
const FULL: Rows = STATUS.done.map((row, y) =>
  [...row].map((c, x) => (isTick(x, y) ? "#" : c)).join(""),
);

/** A disc filling clockwise or unfilling against the clock, in three steps each way. */
function discFrames(from: Rows, to: Rows): Rows[] {
  const { out, into } = diff(from, to);
  out.sort((p, q) => turn(q[0], q[1]) - turn(p[0], p[1]));
  into.sort((p, q) => turn(p[0], p[1]) - turn(q[0], q[1]));
  return play(from, to, [...chunks(out, 3), ...chunks(into, 3)]);
}

export interface StatusFrame {
  status: StatusKind;
  rows: Rows;
}

/**
 * The frames from one status straight to another, computed once for each pair: no status in
 * between ever shows (backlog to in review never passes through in progress). The disc
 * fills clockwise or unfills against the clock in three steps, and done's tick is erased from its
 * tip back to its start before the disc unfills, or drawn from its start to its tip after it fills.
 * The tick keeps done's green while it goes; every other frame takes the colour of `b` at once.
 * The last frame is `b` at rest.
 */
function statusPair(a: StatusKind, b: StatusKind): StatusFrame[] {
  const at = (status: StatusKind) => (rows: Rows) => ({ status, rows });
  if (a === "canceled" || b === "canceled") return sweepFrames(STATUS[a], STATUS[b]).map(at(b));
  if (a === "done") {
    // erase the tick from its tip (right) back to its start, in done's green, then unfill
    const erase = play(
      STATUS.done,
      FULL,
      chunks(
        [...TICK].sort((p, q) => q[0] - p[0]),
        3,
      ),
    );
    return [...erase.map(at(a)), ...discFrames(FULL, STATUS[b]).map(at(b))];
  }
  if (b === "done") {
    // fill the whole disc, then draw the tick from its start to its tip
    const draw = play(
      FULL,
      STATUS.done,
      chunks(
        [...TICK].sort((p, q) => p[0] - q[0]),
        3,
      ),
    );
    return [...discFrames(STATUS[a], FULL), ...draw].map(at(b));
  }
  return discFrames(STATUS[a], STATUS[b]).map(at(b));
}

const memo = <K extends string | number, F>(make: (a: K, b: K) => F[]) => {
  const cache = new Map<string, F[]>();
  return (a: K, b: K): F[] => {
    const key = `${a}>${b}`;
    let frames = cache.get(key);
    if (!frames) {
      frames = make(a, b);
      cache.set(key, frames);
    }
    return frames;
  };
};

const STATUS_MOTION: GlyphMotionSpec<StatusKind, StatusFrame> = {
  rest: (s) => ({ status: s, rows: STATUS[s] }),
  pair: memo(statusPair),
  next: (_from, target) => target,
};

/** Every frame shown when a status changes from `from` to `to` with nothing else in between. */
export function statusFrames(from: StatusKind, to: StatusKind): StatusFrame[] {
  return motionPath(from, to, STATUS_MOTION).slice(1);
}

/** One step of a change: even, a clack per frame, slow enough to read. */
const FRAME_MS = 55;

/**
 * The status of an issue, in its colour: in progress amber, in review blue, done green.
 * When `status` changes, the glyph plays the frames computed for each pair of statuses on the way
 * (glyph-motion.ts): the disc fills or unfills, the tick is drawn or erased. A new status during a
 * change carries on, or walks back down the same frames first: no other frame can show.
 * With reduced motion it changes at once.
 */
export function StatusGlyph({ status, ...rest }: GlyphProps & { status: StatusKind }) {
  const frame = useGlyphMotion(status, STATUS_MOTION, FRAME_MS);
  return (
    <Glyph
      rows={frame.rows}
      data-slot="status-glyph"
      {...rest}
      className={cx("fg-status-glyph", `fg-st-${frame.status}`, rest.className)}
    />
  );
}

const BLANK: Rows = Array.from({ length: 12 }, () => "............");

/** Bars rise and fall in place; to or from urgent (or no priority) the old mark clears from the
 *  top, then the new one draws up from its base. */
const PRIORITY_MOTION: GlyphMotionSpec<PriorityLevel, Rows> = {
  rest: (l) => PRIORITY[l],
  pair: memo((a: PriorityLevel, b: PriorityLevel) =>
    a === 1 || b === 1 || a === 0 || b === 0
      ? [...sweepFrames(PRIORITY[a], BLANK, 2), ...sweepFrames(BLANK, PRIORITY[b], 3)]
      : sweepFrames(PRIORITY[a], PRIORITY[b]),
  ),
  next: (_from, target) => target,
};

const SIZE_MOTION: GlyphMotionSpec<SizeLevel, Rows> = {
  rest: (l) => SIZE[l],
  pair: memo((a: SizeLevel, b: SizeLevel) => sweepFrames(SIZE[a], SIZE[b])),
  next: (_from, target) => target,
};

/** Priority bars; urgent is a filled square with an exclamation mark, in ink. */
export function PriorityGlyph({ level, ...rest }: GlyphProps & { level: PriorityLevel }) {
  const rows = useGlyphMotion(level, PRIORITY_MOTION, FRAME_MS);
  return (
    <Glyph
      rows={rows}
      data-slot="priority-glyph"
      {...rest}
      className={cx(level === 1 ? "fg-pr-urgent" : "fg-pr", rest.className)}
    />
  );
}

/** An estimate: Linear's triangle, filled from its base as the size grows; a change fills or empties it in steps. */
export function SizeGlyph({ level, ...rest }: GlyphProps & { level: SizeLevel }) {
  const rows = useGlyphMotion(level, SIZE_MOTION, FRAME_MS);
  return (
    <Glyph rows={rows} data-slot="size-glyph" {...rest} className={cx("fg-pr", rest.className)} />
  );
}

export function QuarterGlyph({ quarter: q, ...rest }: GlyphProps & { quarter: 1 | 2 | 3 | 4 }) {
  return (
    <Glyph
      rows={quarter(q)}
      data-slot="quarter-glyph"
      {...rest}
      className={cx("fg-pr", rest.className)}
    />
  );
}

/* ---------------------------------------------------------------- project, milestone, rating */

/** A project's box, in pixels: a square with its lid, the lid in the main tone, the body quiet. */
const PROJECT: Rows = grid((x, y) => {
  if (!box(x, y)) return "";
  if (y <= 3) return y === 3 && (x === 1 || x === 10) ? "" : "#";
  if (y === 4) return "";
  if (y >= 6 && y <= 7 && x >= 4 && x <= 7) return "#";
  return x === 1 || x === 10 || y === 10 || (x > 1 && x < 10) ? "o" : "";
});

/** A project: Linear's box, in the project's colour when it has one (`color`, any CSS colour). */
export function ProjectGlyph({ color, style, ...rest }: GlyphProps & { color?: string }) {
  return (
    <Glyph
      rows={PROJECT}
      data-slot="project-glyph"
      {...rest}
      {...(color || style ? { style: { ...style, ...(color ? { color } : {}) } } : {})}
      className={cx("fg-pr", rest.className)}
    />
  );
}

const inDiamond = (x: number, y: number) => Math.abs(x - 5.5) + Math.abs(y - 5.5) <= 5;

/** 0 to 4: a milestone's diamond, outlined when nothing is done, filled from its base by quarters. */
export type MilestoneLevel = 0 | 1 | 2 | 3 | 4;

const diamond = (level: MilestoneLevel): Rows =>
  grid((x, y) => {
    if (!inDiamond(x, y)) return "";
    const edge =
      !inDiamond(x - 1, y) || !inDiamond(x + 1, y) || !inDiamond(x, y - 1) || !inDiamond(x, y + 1);
    if (level > 0 && y >= 11 - level * 2.5) return "#";
    return edge ? (level === 4 ? "#" : "o") : "";
  });

const MILESTONE: Record<MilestoneLevel, Rows> = {
  0: diamond(0),
  1: diamond(1),
  2: diamond(2),
  3: diamond(3),
  4: diamond(4),
};

const MILESTONE_MOTION: GlyphMotionSpec<MilestoneLevel, Rows> = {
  rest: (l) => MILESTONE[l],
  pair: memo((a: MilestoneLevel, b: MilestoneLevel) => sweepFrames(MILESTONE[a], MILESTONE[b])),
  next: (_from, target) => target,
};

/** The quarter of a milestone's progress (0 to 100) its diamond shows. */
export const milestoneLevel = (progress: number): MilestoneLevel =>
  Math.min(4, Math.max(0, Math.floor(progress / 25))) as MilestoneLevel;

/** A milestone: Linear's diamond, filled from its base as its issues are done; a change fills it in steps. */
export function MilestoneGlyph({ progress, ...rest }: GlyphProps & { progress: number }) {
  const rows = useGlyphMotion(milestoneLevel(progress), MILESTONE_MOTION, FRAME_MS);
  return (
    <Glyph
      rows={rows}
      data-slot="milestone-glyph"
      {...rest}
      className={cx("fg-pr", rest.className)}
    />
  );
}

/** A five-point star in pixels. */
const STAR: Rows = [
  ".....##.....",
  ".....##.....",
  "....####....",
  "############",
  ".##########.",
  "..########..",
  "...######...",
  "...######...",
  "..###..###..",
  "..##....##..",
  ".##......##.",
  "............",
];
const STAR_OFF: Rows = STAR.map((row) => row.replaceAll("#", "o"));

/** A rating, 0 to `max` stars: the lit ones in amber, the rest quiet. */
export function RatingGlyph({
  value,
  max = 5,
  size = 12,
  className,
  ...rest
}: GlyphProps & { value: number; max?: number }) {
  return (
    <span data-slot="rating-glyph" {...(rest as object)} className={cx("fg-rating", className)}>
      {Array.from({ length: max }, (_, i) => (
        <Glyph
          key={i}
          rows={i < value ? STAR : STAR_OFF}
          size={size}
          className={i < value ? "fg-rating-on" : "fg-pr"}
        />
      ))}
    </span>
  );
}
