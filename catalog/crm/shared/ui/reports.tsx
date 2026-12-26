// Reports: four questions, four answers. A bar opens the deals behind it.
import { Segmented } from "@stackforge/ui/controls";
import type { FilterValues } from "@stackforge/ui/blocks/app-view";
import { useState, type ReactNode } from "react";
import type { ResultOf } from "@stackforge/sdk/pages";

import type { getReports } from "../../modules/records/index.ts";
import { NONE } from "../domain/filters.ts";
import { scale } from "../domain/scale.ts";
import { useCached } from "./api.ts";
import { money, monthText, plural } from "./format.ts";
import { Page } from "./page.tsx";
import { Face, StageMark, Wait } from "./parts.tsx";
import { go, useCrm } from "./store.tsx";

type Data = ResultOf<typeof getReports>;

interface Bar {
  key: string;
  label: string;
  value: number;
  text: string;
  glyph?: ReactNode;
  onClick?: () => void;
}
function Bars({ rows, none }: { rows: readonly Bar[]; none: string }) {
  const top = Math.max(1, ...rows.map((row) => row.value));
  if (!rows.length) return <p className="fg-faint">{none}</p>;
  return (
    <div className="c-bars">
      {rows.map((row) => (
        <button type="button" key={row.key} onClick={row.onClick} disabled={!row.onClick}>
          <span className="c-bars-l">
            {row.glyph}
            <span className="c-cut">{row.label}</span>
          </span>
          <span className="c-bars-t">
            <i style={{ width: `${(row.value / top) * 100}%` }} />
          </span>
          <span className="c-val">{row.text}</span>
        </button>
      ))}
    </div>
  );
}

/** What is won each month, beside the target when there is one. */
function Months({ months }: { months: Data["months"] }) {
  const { setup } = useCrm();
  const { currency } = setup.settings;
  const aim = months.some((m) => m.target !== null);
  const axis = scale(Math.max(...months.flatMap((m) => [m.won, m.target ?? 0])));
  const top = axis[0]!;
  const short = new Intl.NumberFormat("en-US", { notation: "compact" });
  const say = (m: Data["months"][number]) =>
    `${monthText(m.id)}: ${money(m.won, currency)} won${m.target === null ? "" : `, target ${money(m.target, currency)}`}`;
  return (
    <section className="c-report-wide">
      <h2>
        {aim ? "Won against the target" : "Won each month"}
        {aim ? (
          <span className="fg-legend c-h-end">
            <span>
              <i />
              Won
            </span>
            <span>
              <i className="fg-b" />
              Target
            </span>
          </span>
        ) : null}
      </h2>
      <div className="fg-chart">
        <div className="fg-chart-y">
          {axis.map((n) => (
            <span key={n}>{short.format(n)}</span>
          ))}
        </div>
        <div
          className={months.length > 3 ? "fg-chart-p c-dense" : "fg-chart-p"}
          role="img"
          aria-label={months.map(say).join("; ")}
        >
          {months.map((m) => (
            <div key={m.id} title={say(m)}>
              <i style={{ height: `${(m.won / top) * 100}%` }} />
              {aim ? (
                <i className="fg-b" style={{ height: `${((m.target ?? 0) / top) * 100}%` }} />
              ) : null}
            </div>
          ))}
        </div>
        <div className="fg-chart-x">
          {months.map((m) => (
            <span key={m.id}>{monthText(m.id)}</span>
          ))}
        </div>
      </div>
    </section>
  );
}

export function ReportsPage() {
  const crm = useCrm();
  const [range, setRange] = useState<"quarter" | "year">("quarter");
  const found = useCached<typeof getReports>("records.reports", { range });
  const { data } = found;
  const show = (filters: FilterValues) => () => {
    crm.pages.set("deals", { view: "all", filters });
    go("/deals");
  };
  const figures = (r: Data): [string, string, string][] => {
    const target = r.months.reduce((sum, m) => sum + (m.target ?? 0), 0);
    const ended = r.won.count + r.lost;
    return [
      [
        "Won",
        crm.money(r.won.value),
        target
          ? `${Math.round((r.won.value / target) * 100)}% of the target`
          : plural(r.won.count, "deal"),
      ],
      ["Expected", crm.money(r.expected), `from ${plural(r.open, "open deal")}, by their odds`],
      [
        "Deals won",
        ended ? `${Math.round((r.won.count / ended) * 100)}%` : "0",
        ended ? `of the ${plural(ended, "deal")} that ended` : "no deal ended yet",
      ],
    ];
  };
  return (
    <Page
      title={<b>Reports</b>}
      actions={
        <Segmented
          label="Period"
          size="sm"
          value={range}
          onChange={(value) => setRange(value === "year" ? "year" : "quarter")}
          options={[
            { value: "quarter", label: "This quarter" },
            { value: "year", label: "This year" },
          ]}
        />
      }
    >
      {data ? (
        <div className="c-report">
          <div className="c-figs">
            {figures(data).map(([label, figure, hint]) => (
              <div key={label}>
                <span className="fg-muted">{label}</span>
                <span className="c-fig">{figure}</span>
                <span className="fg-faint">{hint}</span>
              </div>
            ))}
          </div>
          <Months months={data.months} />
          <section>
            <h2>Open deals, by stage</h2>
            <Bars
              none="No open deal"
              rows={crm.setup.stages
                .filter((stage) => stage.end === null)
                .map((stage) => {
                  const value = data.byStage.find((s) => s.id === stage.id)?.value ?? 0;
                  return {
                    key: stage.id,
                    glyph: <StageMark stage={stage} />,
                    label: stage.name,
                    value,
                    text: crm.money(value),
                    onClick: show({ stage: [stage.id] }),
                  };
                })}
            />
          </section>
          <section>
            <h2>Open deals, by person</h2>
            <Bars
              none="No open deal"
              rows={data.byOwner.map(({ id, value }) => ({
                key: id ?? NONE,
                glyph: <Face id={id} />,
                label: crm.who(id)?.name ?? "Nobody",
                value,
                text: crm.money(value),
                onClick: show({ owner: [id ?? NONE], stage: openStages(crm) }),
              }))}
            />
          </section>
          <section>
            <h2>Why deals are lost</h2>
            <Bars
              none="No deal was lost"
              rows={data.reasons.map(({ reason, count }) => ({
                key: reason,
                label: reason,
                value: count,
                text: String(count),
              }))}
            />
          </section>
        </div>
      ) : (
        <Wait error={found.error} />
      )}
    </Page>
  );
}

const openStages = (crm: ReturnType<typeof useCrm>): string[] =>
  crm.setup.stages.filter((stage) => stage.end === null).map((stage) => stage.id);
