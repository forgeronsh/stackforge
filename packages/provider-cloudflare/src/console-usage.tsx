/**
 * What an Organization used over the last 30 days, day by day and app by app, from what its hosts
 * measured, and the limits its apps come close to. Nothing is billed yet.
 */
import type { QuotaView } from "@stackforge/contracts/host-api";

import {
  appName,
  appStamp,
  bytesOf,
  count,
  dayOf,
  type HostingFactsView,
} from "./console-facts.ts";
import { quotaName, quotaUse } from "./console-hosting.tsx";
import { DAY, daysOf, totalsOf, type AppMetrics } from "./console-metrics.ts";
import type { OrgHere } from "./console-model.ts";
import { shell } from "./console-shell.tsx";
import { Empty, Line, List, Page, Rows, Sect } from "./console-ui.tsx";
import type { Rendered } from "./sign-in-page.tsx";
import { Stamp } from "./stamps.tsx";

const USAGE_DAYS = 30;

export interface UsageData {
  facts: HostingFactsView;
  /** The last 30 days, app by app. */
  month: AppMetrics[];
  quotas: { app: string; slug: string; quotas: QuotaView[] }[];
}

const METRICS = ["runs", "errors", "backups"] as const;
export type Metric = (typeof METRICS)[number];
export const metricOf = (value: string | null): Metric =>
  METRICS.find((m) => m === value) ?? "runs";

/** A top for the scale that splits in four round steps. */
export function niceTop(v: number): number {
  const quarter = Math.max(v, 4) / 4;
  const power = 10 ** Math.floor(Math.log10(quarter));
  return ([1, 2, 2.5, 5, 10].find((k) => k * power >= quarter) ?? 10) * power * 4;
}

const HEIGHT = 180;
/** The drawing is stretched to the width of the page: only its lines keep their size. */
const WIDTH = 1000;

/** The kit's plot, drawn on the server: a line of days, each saying its figure under the pointer. */
function Plot({
  label,
  days,
  say,
}: {
  label: string;
  days: { at: number; value: number }[];
  say: (value: number) => string;
}) {
  const top = niceTop(Math.max(...days.map((d) => d.value)));
  const x = (i: number) => (days.length === 1 ? 0 : (i / (days.length - 1)) * WIDTH);
  const y = (value: number) => HEIGHT - (value / top) * HEIGHT;
  const line = days.map((d, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(d.value)}`).join("");
  const ticks = [1, 0.75, 0.5, 0.25, 0];
  const last = days.length - 1;
  const marks = [...new Set([0, Math.round(last / 3), Math.round((last * 2) / 3), last])];
  return (
    <div className="fg-plot">
      <div className="fg-plot-y" style={{ height: HEIGHT }}>
        {ticks.map((t) => (
          <span key={t} style={{ top: `${(1 - t) * 100}%` }}>
            {say(top * t)}
          </span>
        ))}
      </div>
      <div className="fg-plot-area" role="img" aria-label={label}>
        <svg
          height={HEIGHT}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {ticks.slice(0, -1).map((t) => (
            <line
              key={t}
              className="fg-plot-grid"
              x1="0"
              x2={WIDTH}
              y1={y(top * t)}
              y2={y(top * t)}
            />
          ))}
          <path d={`${line}L${WIDTH},${HEIGHT}L0,${HEIGHT}Z`} fill="var(--fill-2)" />
          <path d={line} className="fg-plot-line" />
          <line className="fg-plot-base" x1="0" x2={WIDTH} y1={HEIGHT - 0.5} y2={HEIGHT - 0.5} />
        </svg>
        <div className="fc-plot-days">
          {days.map((d) => (
            <i key={d.at} title={`${dayOf(d.at)}: ${say(d.value)}`} />
          ))}
        </div>
      </div>
      <div className="fg-plot-x">
        {marks.map((i) => (
          <span key={i}>{dayOf(days[i]?.at ?? 0)}</span>
        ))}
      </div>
    </div>
  );
}

const figure = (n: number) =>
  n >= 1000 ? `${count(Math.round(n / 100) / 10)}k` : count(Math.round(n * 10) / 10);

export function usagePage(here: OrgHere, metric: Metric, data: UsageData): Rendered {
  const { org, now } = here;
  const base = `/orgs/${org.handle}`;
  const total = totalsOf(data.month);
  const days = daysOf(data.month, now, USAGE_DAYS);
  const nights = data.facts.backups
    .flatMap((b) => (b.bytes === null ? [] : [{ at: b.at, value: b.bytes }]))
    .toSorted((a, b) => a.at - b.at);
  const latest = nights.at(-1);
  const tabs: { id: Metric; label: string; value: string; when: string }[] = [
    { id: "runs", label: "Requests and jobs", value: count(total.runs), when: "Last 30 days" },
    { id: "errors", label: "Errors", value: count(total.errors), when: "Last 30 days" },
    ...(latest === undefined
      ? []
      : [
          {
            id: "backups" as const,
            label: "Nightly backup",
            value: bytesOf(latest.value),
            when: "The last one",
          },
        ]),
  ];
  const picked = tabs.find((t) => t.id === metric)?.id ?? "runs";
  const shown =
    picked === "backups"
      ? nights
      : days.map((d) => ({ at: d.from, value: picked === "runs" ? d.runs : d.errors }));
  const ranked = org.apps
    .map((a) => ({
      ...a,
      total: data.month.find((m) => m.app === a.app)?.metrics?.total,
      kept: data.facts.apps.find((f) => f.app === a.app),
    }))
    .toSorted((a, b) => (b.total?.runs ?? 0) - (a.total?.runs ?? 0));
  const close = data.quotas.flatMap((a) =>
    a.quotas
      .filter((q) => q.limit !== null && q.limit > 0 && q.used / q.limit >= 0.5)
      .map((q) => ({ app: a.app, slug: a.slug, quota: q, share: q.used / (q.limit ?? 1) })),
  );
  return shell(here, org, {
    at: `${base}/usage`,
    title: "Usage",
    actions: <span className="fg-muted">Last 30 days</span>,
    children: (
      <Page>
        {total.runs === 0 ? (
          <Empty
            stamp="usage"
            title="Nothing to count yet"
            text="Requests, jobs and errors show here from the first day of use."
          />
        ) : (
          <div className="fc-stats">
            <nav className="fg-mtabs" aria-label="Figures">
              {tabs.map((t) => (
                <a
                  key={t.id}
                  className="fg-mtab"
                  href={t.id === "runs" ? `${base}/usage` : `${base}/usage?metric=${t.id}`}
                  {...(t.id === picked ? { "aria-current": "true" as const } : {})}
                >
                  <span>{t.label}</span>
                  <span className="fg-stat-v">{t.value}</span>
                  <span className="fg-stat-when">{t.when}</span>
                </a>
              ))}
            </nav>
            <div className="fg-mtabs-body">
              <Plot
                label={`${tabs.find((t) => t.id === picked)?.label ?? ""} per day`}
                days={shown}
                say={picked === "backups" ? (v) => bytesOf(Math.round(v)) : figure}
              />
            </div>
          </div>
        )}
        <Sect title="By app, last 30 days">
          <Rows
            label="Usage by app"
            columns={[
              { label: "App" },
              { label: "Requests and jobs", end: true },
              { label: "Share", end: true, wide: true },
              { label: "Errors", end: true, wide: true },
              { label: "Database", end: true },
              { label: "Files", end: true, wide: true },
            ]}
            rows={ranked.map((a) => ({
              key: a.app,
              href: `${base}/hosting/apps/${a.slug}`,
              mark: <Stamp name={appStamp(a.app)} size={20} />,
              name: appName(a.app, a.slug),
              cells: [
                a.total === undefined ? (
                  <span className="fg-faint">Unknown</span>
                ) : (
                  count(a.total.runs)
                ),
                total.runs === 0
                  ? "0%"
                  : `${Math.round(((a.total?.runs ?? 0) / total.runs) * 100)}%`,
                count(a.total?.errors ?? 0),
                bytesOf(a.kept?.database ?? null),
                a.kept?.files === 0 ? (
                  <span className="fg-faint">None</span>
                ) : (
                  bytesOf(a.kept?.files ?? null)
                ),
              ],
            }))}
          />
        </Sect>
        {close.length === 0 ? null : (
          <Sect
            title="Close to a limit"
            line="Past it, an app waits or is refused. Admins see it too."
          >
            <List>
              {close
                .toSorted((a, b) => b.share - a.share)
                .map((c) => (
                  <Line
                    key={`${c.app}${c.quota.name}`}
                    href={`${base}/hosting/apps/${c.slug}`}
                    mark={<Stamp name={appStamp(c.app)} size={24} />}
                    title={`${appName(c.app, c.slug)}: ${quotaName(c.quota)}`}
                    sub={quotaUse(c.quota)}
                    end={`${Math.round(c.share * 100)}%`}
                  />
                ))}
            </List>
          </Sect>
        )}
        <p className="fc-prose fg-muted">
          Forgeron Cloud is in preview: nothing is billed. <a href="/billing">Billing</a>
        </p>
      </Page>
    ),
  });
}

/** Since when the measures of the page are read. */
export const usageSince = (now: number): string =>
  new Date((Math.floor(now / DAY) + 1 - USAGE_DAYS) * DAY).toISOString();
