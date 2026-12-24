/**
 * A Stamp as inline SVG: its pixels, inside the white border of a sticker. Drawn on the server,
 * with attributes only, so the page's policy has nothing more to allow.
 */
import { ART, PALETTE } from "./stamp-art.ts";

export type StampName = keyof typeof ART;

/** The white border, in pixels of the drawing. */
const EDGE = 2;

/** One path per letter of `rows`, a rectangle per run of equal pixels. */
function paths(rows: readonly string[]): [string, string][] {
  const d = new Map<string, string>();
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      const c = row.charAt(x);
      let n = 1;
      while (row.charAt(x + n) === c) n++;
      if (c !== ".") d.set(c, `${d.get(c) ?? ""}M${x} ${y}h${n}v1h-${n}z`);
      x += n;
    }
  });
  return [...d];
}

/** The drawing, `EDGE` pixels wider on each side, with everything near it or enclosed marked. */
function silhouette(rows: readonly string[]): string[] {
  const size = rows.length + EDGE * 2;
  const near = new Set<number>();
  rows.forEach((row, y) => {
    [...row].forEach((c, x) => {
      if (c === ".") return;
      for (let dy = -EDGE; dy <= EDGE; dy++)
        for (let dx = -EDGE; dx <= EDGE; dx++)
          if (Math.abs(dx) + Math.abs(dy) < EDGE * 2)
            near.add((y + EDGE + dy) * size + x + EDGE + dx);
    });
  });
  // What the outside reaches stays empty; the holes of the drawing are part of the sticker.
  const outside = new Set<number>();
  const queue: number[] = [];
  const visit = (at: number) => {
    if (near.has(at) || outside.has(at)) return;
    outside.add(at);
    queue.push(at);
  };
  for (let i = 0; i < size; i++)
    for (const at of [i, size * (size - 1) + i, size * i, size * i + size - 1]) visit(at);
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    const x = at % size;
    if (x > 0) visit(at - 1);
    if (x < size - 1) visit(at + 1);
    if (at >= size) visit(at - size);
    if (at < size * (size - 1)) visit(at + size);
  }
  return Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => (outside.has(y * size + x) ? "." : "#")).join(""),
  );
}

/** The Stamp `name`, its drawing `size` pixels wide (the border adds a little around it). */
export function Stamp({ name, size = 48 }: { name: StampName; size?: number }) {
  const rows = ART[name];
  const box = rows.length + EDGE * 2;
  const side = (size * box) / rows.length;
  return (
    <svg
      className="fc-stamp"
      width={side}
      height={side}
      viewBox={`0 0 ${box} ${box}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {paths(silhouette(rows)).map(([, d]) => (
        <path key="edge" fill="#fff" d={d} />
      ))}
      <g transform={`translate(${EDGE} ${EDGE})`}>
        {paths(rows).map(([c, d]) => (
          <path key={c} fill={PALETTE[c]} d={d} />
        ))}
      </g>
    </svg>
  );
}
