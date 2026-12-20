import type { ComponentProps, CSSProperties } from "react";
import { cx } from "./cx";

/**
 * The patterns of Trame's pixel loaders (packages/trame/src/fx.js): each gives a cell the moment it
 * lights up, from 0 to 1, or `null` to leave it unlit.
 */
export type PixelLoaderPattern =
  | "wave"
  | "rings"
  | "fold"
  | "diagonal"
  | "sweep"
  | "orbit"
  | "radar"
  | "spiral"
  | "snake"
  | "rain";

export const PIXEL_LOADER_PATTERNS: ReadonlyArray<PixelLoaderPattern> = [
  "wave",
  "rings",
  "fold",
  "diagonal",
  "sweep",
  "orbit",
  "radar",
  "spiral",
  "snake",
  "rain",
];

const ring = (x: number, y: number, n: number) => {
  const c = (n - 1) / 2;
  return Math.max(Math.abs(x - c), Math.abs(y - c));
};

/** The order of the cells from the centre outwards, by `"x,y"`. */
function spiralOrder(n: number): Map<string, number> {
  const order = new Map<string, number>();
  let x = Math.floor((n - 1) / 2);
  let y = x;
  let dx = 1;
  let dy = 0;
  let len = 1;
  let k = 0;
  let turn = 0;
  while (k < n * n && len <= n * 2) {
    for (let i = 0; i < len; i++) {
      if (x >= 0 && y >= 0 && x < n && y < n) order.set(`${x},${y}`, k++);
      x += dx;
      y += dy;
    }
    [dx, dy] = [-dy, dx];
    if (++turn % 2 === 0) len++;
  }
  return order;
}

const angle = (x: number, y: number, n: number) => {
  const c = (n - 1) / 2;
  const a = Math.atan2(y - c, x - c) / (Math.PI * 2) + 0.25;
  return a - Math.floor(a);
};

const FX: Record<PixelLoaderPattern, (x: number, y: number, n: number) => number | null> = {
  wave: (x, y, n) => {
    const c = (n - 1) / 2;
    return ((Math.abs(x - c) + Math.abs(y - c)) / (2 * c + 1)) * 0.8;
  },
  rings: (x, y, n) => (ring(x, y, n) / ((n - 1) / 2 + 1)) * 0.8,
  fold: (x, y, n) => {
    const c = (n - 1) / 2;
    return ((c - ring(x, y, n)) / (c + 1)) * 0.8;
  },
  diagonal: (x, y, n) => ((x + y) / (2 * n - 1)) * 0.85,
  sweep: (x, _y, n) => (x / n) * 0.85,
  orbit: (x, y, n) => {
    const r = ring(x, y, n);
    if (r < 0.4) return null;
    const a = angle(x, y, n);
    return Math.round(r + 0.01) % 2 ? a : 1 - a - 1e-6;
  },
  radar: (x, y, n) => (ring(x, y, n) < 0.4 ? null : angle(x, y, n)),
  spiral: (x, y, n) => ((spiralOrder(n).get(`${x},${y}`) ?? 0) / (n * n)) * 0.82,
  snake: (x, y, n) => (y * n + (y % 2 ? n - 1 - x : x)) / (n * n),
  rain: (x, y, n) => {
    const v = x * 0.38 + (y / n) * 0.45;
    return v - Math.floor(v);
  },
};

/** The cells of an n by n loader, row by row: each one's moment (0 to 1), or null when it stays unlit. */
export function pixelLoaderCells(pattern: PixelLoaderPattern, n: number): Array<number | null> {
  const size = Math.max(2, Math.min(9, Math.round(n)));
  const fx = FX[pattern] ?? FX.wave;
  const cells: Array<number | null> = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = fx(x, y, size);
      cells.push(d === null ? null : Math.round(d * 1000) / 1000);
    }
  }
  return cells;
}

export interface PixelLoaderProps extends Omit<ComponentProps<"span">, "children"> {
  /** How the light moves across the grid. Default `wave`. */
  pattern?: PixelLoaderPattern;
  /** Cells per side, 2 to 9: 3 (default), 4, 5, 7… */
  cells?: number;
  /** The size of a cell: `sm` 2px, `md` 3px (default), `lg` 5px, `xl` 8px; denser grids step down. */
  size?: "sm" | "md" | "lg" | "xl";
  /** `slow` 2.2s, `normal` 1.4s, `fast` 0.9s per loop. */
  speed?: "slow" | "normal" | "fast";
  /** Said to assistive technology ("Loading"). Without it the loader is decorative. */
  label?: string;
}

/**
 * Trame's pixel loader: an n by n grid whose cells light up in steps, in a pattern, in the text
 * colour. Under reduced motion it shows the pattern still.
 */
export function PixelLoader({
  pattern = "wave",
  cells = 3,
  size = "md",
  speed = "normal",
  label,
  className,
  style,
  ...rest
}: PixelLoaderProps) {
  const grid = pixelLoaderCells(pattern, cells);
  const n = Math.sqrt(grid.length);
  return (
    <span
      data-slot="pixel-loader"
      data-n={n}
      {...(label ? { role: "status", "aria-label": label } : { "aria-hidden": true })}
      {...rest}
      className={cx(
        "fg-pxl",
        size !== "md" && `fg-pxl-${size}`,
        speed !== "normal" && `fg-pxl-${speed}`,
        className,
      )}
      style={{ ...style, "--n": n } as CSSProperties}
    >
      {grid.map((d, i) =>
        d === null ? (
          <i key={i} className="fg-pxl-off" />
        ) : (
          <i key={i} style={{ "--d": d } as CSSProperties} />
        ),
      )}
    </span>
  );
}
