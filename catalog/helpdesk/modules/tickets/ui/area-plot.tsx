// The days of a figure, this period over the one before (dotted). Drawn in real pixels.
import { useEffect, useId, useRef, useState, type PointerEvent } from "react";

import { niceTop } from "./figures.ts";

/** The width an element is drawn at. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watch = new ResizeObserver(([e]) => {
      if (e) setWidth(Math.round(e.contentRect.width));
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

const H = 180;
type Series = ReadonlyArray<number | null>;

interface AreaPlotProps {
  now: Series;
  before: Series;
  days: readonly string[];
  hover: number | null;
  onHover: (day: number | null) => void;
  format: (value: number) => string;
  label: string;
}

export function AreaPlot({ now, before, days, hover, onHover, format, label }: AreaPlotProps) {
  const id = useId();
  const [ref, w] = useWidth();
  const top = niceTop(Math.max(0, ...now.map((v) => v ?? 0), ...before.map((v) => v ?? 0)));
  const n = now.length;
  const step = w / Math.max(1, n - 1);
  const x = (i: number) => i * step;
  const y = (v: number) => H - (v / top) * H;
  // A day without an answer has no figure: the line goes over it.
  const points = (s: Series) => s.flatMap((v, i) => (v === null ? [] : [{ x: x(i), y: y(v) }]));
  const line = (s: Series) =>
    points(s)
      .map((p, i) => `${i ? "L" : "M"}${p.x},${p.y}`)
      .join("");
  const drawn = points(now);
  const area = drawn.length
    ? `${line(now)}L${drawn.at(-1)?.x},${H}L${drawn[0]?.x},${H}Z`
    : undefined;
  const ticks = [1, 0.75, 0.5, 0.25, 0];
  const marks = [0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1];
  const at = hover === null ? null : Math.round(x(hover)) + 0.5;
  const nowAt = hover === null ? null : (now[hover] ?? null);
  const beforeAt = hover === null ? null : (before[hover] ?? null);

  const move = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    onHover(Math.min(n - 1, Math.max(0, Math.round((e.clientX - box.left) / step))));
  };

  return (
    <div className="fg-plot">
      <div className="fg-plot-y" style={{ height: H }}>
        {ticks.map((t) => (
          <span key={t} style={{ top: `${(1 - t) * 100}%` }}>
            {format(top * t)}
          </span>
        ))}
      </div>
      <div
        ref={ref}
        className="fg-plot-area"
        onPointerMove={move}
        onPointerLeave={() => onHover(null)}
        role="img"
        aria-label={label}
      >
        <svg width={w} height={H} aria-hidden="true">
          <defs>
            <pattern id={`${id}d`} width="2" height="2" patternUnits="userSpaceOnUse">
              <rect width="1" height="1" fill="var(--ink-3)" />
            </pattern>
          </defs>
          {ticks.slice(0, -1).map((t) => (
            <line key={t} className="fg-plot-grid" x1="0" x2={w} y1={y(top * t)} y2={y(top * t)} />
          ))}
          {area ? <path d={area} fill={`url(#${id}d)`} opacity="0.7" /> : null}
          <path d={line(before)} className="fg-plot-line-b" />
          <path d={line(now)} className="fg-plot-line" />
          <line className="fg-plot-base" x1="0" x2={w} y1={H - 0.5} y2={H - 0.5} />
          {at === null ? null : (
            <g>
              <line className="fg-plot-cross" x1={at} x2={at} y1="0" y2={H} />
              {beforeAt === null ? null : (
                <rect
                  className="fg-plot-pt-b"
                  x={at - 3}
                  y={y(beforeAt) - 3}
                  width="6"
                  height="6"
                />
              )}
              {nowAt === null ? null : (
                <rect className="fg-plot-pt" x={at - 3.5} y={y(nowAt) - 3.5} width="7" height="7" />
              )}
            </g>
          )}
        </svg>
      </div>
      <div className="fg-plot-x">
        {marks.map((i, at_) => (
          <span key={at_}>{days[i]}</span>
        ))}
      </div>
    </div>
  );
}
