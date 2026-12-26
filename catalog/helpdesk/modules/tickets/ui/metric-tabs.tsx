// The figures are the tabs of the chart under them. Hover a day: every figure shows that day.
import { ChartDownIcon, ChartUpIcon } from "@forgeron/icons";
import { Badge } from "@stackforge/ui/badge";
import { Segmented } from "@stackforge/ui/controls";
import type { ResultOf } from "@stackforge/sdk/pages";
import { useState, type KeyboardEvent } from "react";

import type { reportTickets } from "../queries/report-tickets.query.ts";
import { AreaPlot } from "./area-plot.tsx";
import { change, FIGURES, type Figure, type FigureId } from "./figures.ts";

export type Range = 7 | 30 | 90;
const RANGES: readonly Range[] = [7, 30, 90];

const day = (at: string, weekday = false) =>
  new Date(at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(weekday ? { weekday: "short" } : {}),
  });

interface MetricTabsProps {
  report: ResultOf<typeof reportTickets>;
  range: Range;
  onRange: (range: Range) => void;
}

export function MetricTabs({ report, range, onRange }: MetricTabsProps) {
  const [picked, setPicked] = useState<FigureId>("opened");
  const [hover, setHover] = useState<number | null>(null);
  const { days } = report;
  const over = hover === null ? undefined : days[hover];
  const active = FIGURES.find((f) => f.id === picked) ?? (FIGURES[0] as Figure);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const at = (i + by + FIGURES.length) % FIGURES.length;
    const next = FIGURES[at];
    if (!by || !next) return;
    setPicked(next.id);
    (e.currentTarget.parentElement?.children[at] as HTMLElement | undefined)?.focus();
  };

  return (
    <div className="fg-stats">
      <div className="fg-b-row">
        <h2 className="fg-b-h3">{over ? day(over.at, true) : `Last ${range} days`}</h2>
        <span className="fg-sp">
          <Segmented
            size="sm"
            label="Range"
            value={String(range)}
            onChange={(v) => {
              setHover(null);
              onRange(Number(v) as Range);
            }}
            options={RANGES.map((n) => ({ value: String(n), label: `${n} days` }))}
          />
        </span>
      </div>
      <div className="fg-slab">
        <div className="fg-mtabs" role="tablist" aria-label="Figures">
          {FIGURES.map((figure, i) => {
            const value = (over ?? report).now[figure.id];
            const moved = over
              ? null
              : change(figure, report.now[figure.id], report.before[figure.id]);
            const on = figure.id === picked;
            return (
              <button
                key={figure.id}
                type="button"
                role="tab"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                className="fg-mtab"
                onClick={() => setPicked(figure.id)}
                onKeyDown={(e) => onKey(e, i)}
              >
                <span>{figure.label}</span>
                <span className="fg-mtab-row">
                  <span className="fg-stat-v">
                    {value === null ? "None" : figure.format(value)}
                  </span>
                  {moved ? (
                    <Badge
                      tone={moved.tone}
                      {...(moved.text === "same"
                        ? {}
                        : { icon: moved.up ? ChartUpIcon : ChartDownIcon })}
                    >
                      {moved.text}
                    </Badge>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
        <div className="fg-mtabs-body" role="tabpanel" aria-label={active.label}>
          <AreaPlot
            now={days.map((d) => d.now[active.id])}
            before={days.map((d) => d.before[active.id])}
            days={days.map((d) => day(d.at))}
            hover={hover}
            onHover={setHover}
            format={active.format}
            label={`${active.label} per day over the last ${range} days`}
          />
          <div className="fg-keys hd-legend">
            <span>
              <i className="fg-key fg-key-line" />
              This period
            </span>
            <span>
              <i className="fg-key fg-key-dash" />
              Previous period
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
