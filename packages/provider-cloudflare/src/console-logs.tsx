/**
 * The logs of an Organization: every run of its apps (a request, a job, a mail...), with what it
 * wrote and what it asked of its host; then the same errors grouped. The filters are the page's
 * address, so a search can be sent to someone. The bars count every run of the window, from the
 * measures of the hosts; the lines are read as one goes back.
 */
import { ArrowRight01Icon, Cancel01Icon, Search01Icon } from "@forgeron/icons";
import type {
  ErrorGroup,
  MetricsView,
  RunDetail,
  RunKind,
  RunView,
} from "@stackforge/contracts/host-api";
import { Icon } from "@stackforge/ui/icon";
import { LogView, type LogLine } from "@stackforge/ui/log-view";
import type { ReactNode } from "react";

import { appName, appStamp, count, duration, plural, stampOf } from "./console-facts.ts";
import { DAY, HOUR, slicesOf, totalsOf, type AppMetrics } from "./console-metrics.ts";
import type { OrgHere } from "./console-model.ts";
import { notFoundPage, shell } from "./console-shell.tsx";
import {
  Empty,
  Facts,
  Hidden,
  LinkKey,
  Mono,
  Page,
  Pills,
  Rows,
  Sect,
  State,
  When,
  type Fact,
} from "./console-ui.tsx";
import type { Rendered } from "./sign-in-page.tsx";
import { Stamp } from "./stamps.tsx";

/** The windows one can look at: the bars of each fall on whole buckets of the measures. */
const RANGES = {
  "1h": { label: "Last hour", ms: HOUR, slices: 30, step: "minute" },
  "24h": { label: "Last 24 hours", ms: DAY, slices: 24, step: "hour" },
  "7d": { label: "Last 7 days", ms: 7 * DAY, slices: 28, step: "hour" },
} as const;
type Range = keyof typeof RANGES;

const KINDS: Record<RunKind, string> = {
  request: "Page",
  api: "API",
  mcp: "AI",
  bridge: "Other app",
  cron: "Scheduled job",
  timer: "Timer",
  queue: "Queue",
  webhook: "Webhook",
  mail: "Mail",
  workflow: "Workflow",
};
const isKind = (value: string): value is RunKind => Object.hasOwn(KINDS, value);

const SHOWS = { failed: "Failed", warn: "With a warning" } as const;

/** What the address of the page asks for. */
export interface LogsQuery {
  app?: string;
  range: Range;
  show?: keyof typeof SHOWS;
  kind?: RunKind;
  text?: string;
  /** One slice of the bars. */
  from?: string;
  to?: string;
  live?: boolean;
}

const moment = (value: string | null): string | undefined =>
  value === null || Number.isNaN(Date.parse(value)) ? undefined : new Date(value).toISOString();

export function logsQuery(params: URLSearchParams): LogsQuery {
  const range = params.get("range") ?? "";
  const show = params.get("show") ?? "";
  const kind = params.get("kind") ?? "";
  const text = (params.get("text") ?? "").trim().slice(0, 200);
  const app = params.get("app") ?? "";
  const from = moment(params.get("from"));
  const to = moment(params.get("to"));
  return {
    range: Object.hasOwn(RANGES, range) ? (range as Range) : "24h",
    ...(/^[a-z][a-z0-9]{0,38}$/.test(app) ? { app } : {}),
    ...(Object.hasOwn(SHOWS, show) ? { show: show as keyof typeof SHOWS } : {}),
    ...(isKind(kind) ? { kind } : {}),
    ...(text === "" ? {} : { text }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(params.get("live") === "1" ? { live: true } : {}),
  };
}

/** The runs to ask each app for (`admin.logs.search`). */
export function runFilter(q: LogsQuery, now: number): Record<string, unknown> {
  return {
    limit: 60,
    since: q.from ?? new Date(now - RANGES[q.range].ms).toISOString(),
    ...(q.to === undefined ? {} : { until: q.to }),
    ...(q.show === "failed" ? { failed: true } : {}),
    ...(q.show === "warn" ? { level: "warn" } : {}),
    ...(q.kind === undefined ? {} : { kind: q.kind }),
    ...(q.text === undefined ? {} : { text: q.text }),
  };
}

/** What the measures are asked for (`admin.metrics.get`): the window, whatever the filters. */
export const metricsFilter = (q: LogsQuery, now: number) => ({
  step: RANGES[q.range].step,
  since: new Date(now - RANGES[q.range].ms).toISOString(),
});

interface AppRuns {
  app: string;
  slug: string;
  runs: RunView[];
  /** Older ones match too. */
  more: boolean;
}

export interface LogsData {
  /** The runs of each app asked. */
  found: AppRuns[];
  /** The measures of every app over the window. */
  measured: AppMetrics[];
}

const PAGE = 60;

export function logsPage(here: OrgHere, q: LogsQuery, data: LogsData): Rendered {
  const { org, now } = here;
  const base = `/orgs/${org.handle}/logs`;
  const { live, ...still } = q;
  const link = (change: { [K in keyof LogsQuery]?: LogsQuery[K] | undefined }): string => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries({ ...still, ...change }))
      if (value !== undefined && !(name === "range" && value === "24h"))
        params.set(name, value === true ? "1" : String(value));
    return params.size === 0 ? base : `${base}?${params.toString()}`;
  };
  const all = data.found
    .flatMap((f) => f.runs.map((run) => ({ app: f.app, slug: f.slug, run })))
    .toSorted((a, b) => Date.parse(b.run.at) - Date.parse(a.run.at));
  const rows = all.slice(0, PAGE);
  const older = all.length > PAGE || data.found.some((f) => f.more);
  const last = rows.at(-1);
  const facets = <Facets q={q} link={link} here={here} measured={data.measured} />;
  const filtered = q.kind !== undefined || q.text !== undefined || q.show === "warn";
  return shell(here, org, {
    at: base,
    title: "Logs",
    full: true,
    views: <Views base={base} at="runs" />,
    ...(live === true ? { refresh: 5 } : {}),
    actions: (
      <LinkKey href={live === true ? link({}) : link({ live: true })} variant="ghost">
        <LiveMark on={live === true} />
      </LinkKey>
    ),
    children: (
      <div className="fg-logs fc-logs">
        <aside className="fg-logs-side" aria-label="Filters">
          {facets}
        </aside>
        <div className="fg-logs-main">
          <form className="fg-logs-q" method="get" action={base} role="search">
            <Icon icon={Search01Icon} size={12} variant="mono" />
            <Chips q={q} link={link} />
            <Hidden
              fields={Object.fromEntries(
                Object.entries(still)
                  .filter(([name]) => name !== "text")
                  .map(([name, value]) => [name, String(value)]),
              )}
            />
            <input
              name="text"
              aria-label="Search the logs"
              placeholder="Search messages, paths, errors"
              defaultValue={q.text}
              maxLength={200}
            />
          </form>
          <details className="fc-side-narrow fg-logs-side">
            <summary>Filters</summary>
            {facets}
          </details>
          {filtered ? null : <Bars q={q} link={link} measured={data.measured} now={now} />}
          <div className="fg-logs-rows">
            {rows.map((r) => (
              <Run key={`${r.app}${r.run.id}`} here={here} {...r} />
            ))}
            {rows.length === 0 ? (
              <Empty
                stamp="logs"
                title={filtered || q.app !== undefined ? "Nothing matches" : "Nothing ran"}
                text={`No run in this window (${RANGES[q.range].label.toLowerCase()}).`}
                {...(filtered || q.app !== undefined
                  ? { action: <LinkKey href={base}>Clear the filters</LinkKey> }
                  : {})}
              />
            ) : null}
            {older && last !== undefined ? (
              <div className="fc-older">
                <LinkKey
                  href={link({
                    from: q.from ?? new Date(now - RANGES[q.range].ms).toISOString(),
                    to: last.run.at,
                  })}
                >
                  Older
                </LinkKey>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    ),
  });
}

const LiveMark = ({ on }: { on: boolean }) =>
  on ? <State tone="success">Live</State> : <span>Go live</span>;

const Views = ({ base, at }: { base: string; at: "runs" | "errors" }) => (
  <Pills
    label="Logs"
    items={[
      { href: base, label: "Runs", on: at === "runs" },
      { href: `${base}/errors`, label: "Errors", on: at === "errors" },
    ]}
  />
);

type Link = (change: { [K in keyof LogsQuery]?: LogsQuery[K] | undefined }) => string;

/** The values one can pick, each a link that picks it, or lets it go. */
function Facets({
  q,
  link,
  here,
  measured,
}: {
  q: LogsQuery;
  link: Link;
  here: OrgHere;
  measured: AppMetrics[];
}) {
  const value = (label: string, on: boolean, href: string, n?: number) => (
    <a key={label} href={href} {...(on ? { "aria-current": "true" as const } : {})}>
      {label}
      {n === undefined ? null : <span className="fg-mono fg-faint">{count(n)}</span>}
    </a>
  );
  const asked = q.app === undefined ? measured : measured.filter((m) => m.slug === q.app);
  const kinds = new Map<RunKind, number>();
  for (const { metrics } of asked)
    for (const n of (metrics as MetricsView | null)?.names ?? [])
      kinds.set(n.kind, (kinds.get(n.kind) ?? 0) + n.runs);
  return (
    <>
      <section>
        <b>When</b>
        {Object.entries(RANGES).map(([id, r]) =>
          value(
            r.label,
            id === q.range && q.from === undefined,
            link({ range: id as Range, from: undefined, to: undefined }),
          ),
        )}
      </section>
      <section>
        <b>App</b>
        {here.org.apps.map((a) =>
          value(
            appName(a.app, a.slug),
            a.slug === q.app,
            link({ app: a.slug === q.app ? undefined : a.slug }),
            measured.find((m) => m.app === a.app)?.metrics?.total.runs,
          ),
        )}
      </section>
      <section>
        <b>Show</b>
        {Object.entries(SHOWS).map(([id, label]) =>
          value(
            label,
            id === q.show,
            link({ show: id === q.show ? undefined : (id as keyof typeof SHOWS) }),
            id === "failed" ? totalsOf(asked).errors : undefined,
          ),
        )}
      </section>
      {kinds.size === 0 ? null : (
        <section>
          <b>Kind</b>
          {[...kinds]
            .toSorted((a, b) => b[1] - a[1])
            .map(([kind, n]) =>
              value(
                KINDS[kind],
                kind === q.kind,
                link({ kind: kind === q.kind ? undefined : kind }),
                n,
              ),
            )}
        </section>
      )}
    </>
  );
}

function Chips({ q, link }: { q: LogsQuery; link: Link }) {
  const chips: [string, string, string][] = [
    ...(q.app === undefined
      ? []
      : [["app", q.app, link({ app: undefined })] as [string, string, string]]),
    ...(q.show === undefined
      ? []
      : [
          ["show", SHOWS[q.show].toLowerCase(), link({ show: undefined })] as [
            string,
            string,
            string,
          ],
        ]),
    ...(q.kind === undefined
      ? []
      : [
          ["kind", KINDS[q.kind].toLowerCase(), link({ kind: undefined })] as [
            string,
            string,
            string,
          ],
        ]),
    ...(q.from === undefined && q.to === undefined
      ? []
      : [
          ["until", stampOf(q.to ?? q.from ?? ""), link({ from: undefined, to: undefined })] as [
            string,
            string,
            string,
          ],
        ]),
  ];
  return (
    <>
      {chips.map(([name, value, href]) => (
        <span key={name} className="fg-logs-chip">
          <span className="fg-faint">{name}</span>=<b>{value}</b>
          <a href={href} aria-label={`Remove ${name} ${value}`}>
            <Icon icon={Cancel01Icon} size={10} variant="mono" />
          </a>
        </span>
      ))}
    </>
  );
}

/** Every run of the window, in bars: one opens its slice of time. */
function Bars({
  q,
  link,
  measured,
  now,
}: {
  q: LogsQuery;
  link: Link;
  measured: AppMetrics[];
  now: number;
}) {
  const asked = q.app === undefined ? measured : measured.filter((m) => m.slug === q.app);
  if (asked.every((a) => a.metrics === null)) return null;
  const { ms, slices, label } = RANGES[q.range];
  const bars = slicesOf(asked, { since: now - ms, until: now, slices });
  const { runs, errors } = totalsOf(asked);
  const max = Math.max(1, ...bars.map((b) => b.runs));
  const picked = q.from === undefined ? null : Date.parse(q.from);
  return (
    <div className="fg-logs-hist">
      <span className="fg-b-row">
        <b className="fg-mono">{count(runs)}</b>
        <span className="fg-faint">
          {runs === 1 ? "run" : "runs"}, {plural(errors, "error")}, {label.toLowerCase()}
        </span>
        <span className="fg-sp fg-logs-legend">
          <span data-level="info">
            <i />
            fine
          </span>
          <span data-level="error">
            <i />
            failed
          </span>
        </span>
      </span>
      <div
        className="fg-logs-bars"
        style={{ gridTemplateColumns: `repeat(${slices}, minmax(0, 1fr))` }}
      >
        {bars.map((b) => {
          const said = `${stampOf(b.from)} to ${stampOf(b.to)} UTC: ${plural(b.runs, "run")}, ${plural(b.errors, "error")}`;
          const from = new Date(b.from).toISOString();
          return (
            <a
              key={b.from}
              href={link({ from, to: new Date(b.to).toISOString() })}
              title={said}
              aria-label={said}
              {...(picked !== null && (picked < b.from - 1 || picked >= b.to)
                ? { "data-dim": "" }
                : {})}
            >
              <span style={{ height: `${(b.runs / max) * 100}%` }}>
                {b.errors === 0 ? null : <i data-level="error" style={{ flexGrow: b.errors }} />}
                {b.runs === b.errors ? null : (
                  <i data-level="info" style={{ flexGrow: b.runs - b.errors }} />
                )}
              </span>
            </a>
          );
        })}
      </div>
    </div>
  );
}

const levelOf = (run: RunView): "info" | "warn" | "error" =>
  !run.ok || run.lines.some((l) => l.level === "error")
    ? "error"
    : run.lines.some((l) => l.level === "warn")
      ? "warn"
      : "info";

/** What a run is, in one line: its error, else what it was asked. */
const wordsOf = (run: RunView): string =>
  run.error?.message ??
  (run.path === null ? run.name : run.name === "page" ? run.path : `${run.name} ${run.path}`);

const linesOf = (run: RunView): LogLine[] =>
  run.lines.map((l) => ({
    time: l.at.slice(11, 23),
    level: l.level === "debug" ? "info" : l.level,
    text:
      l.fields === undefined || Object.keys(l.fields).length === 0
        ? l.message
        : `${l.message} ${JSON.stringify(l.fields)}`,
  }));

const personIn = (here: OrgHere, id: string | null): string => {
  if (id === null) return "Nobody: the app itself";
  const person = here.org.members.find((m) => m.id === id);
  return person === undefined ? id : person.name === "" ? person.email : person.name;
};

function Run({ here, app, slug, run }: { here: OrgHere; app: string; slug: string; run: RunView }) {
  const level = levelOf(run);
  const lines = linesOf(run);
  const facts: [string, ReactNode][] = [
    ["kind", KINDS[run.kind]],
    ["name", run.name],
    ...(run.path === null ? [] : [["path", run.path] as [string, string]]),
    ...(run.status === null ? [] : [["status", run.status] as [string, number]]),
    ["person", personIn(here, run.person)],
    ["version", run.version],
  ];
  return (
    <details className="fg-logs-row" data-level={level}>
      <summary className="fg-logs-line">
        <Icon icon={ArrowRight01Icon} size={10} variant="mono" />
        <time className="fg-mono fg-faint" dateTime={run.at} data-local="time">
          {run.at.slice(11, 19)}
        </time>
        <span className="fg-mono fc-app-of">{appName(app, slug)}</span>
        <span className="fg-grow">{wordsOf(run)}</span>
        <span className="fg-mono fg-faint">{run.ms === null ? "running" : duration(run.ms)}</span>
      </summary>
      <dl className="fg-logs-kv">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="fg-mono">{v}</dd>
          </div>
        ))}
        <div>
          <dt>more</dt>
          <dd>
            <a href={`/orgs/${here.org.handle}/logs/${slug}/${encodeURIComponent(run.id)}`}>
              Everything it did
            </a>
          </dd>
        </div>
      </dl>
      {lines.length === 0 ? null : <LogView lines={lines} />}
    </details>
  );
}

/** One run in full: what it asked of its host, call by call, and what it wrote. */
export function runPage(here: OrgHere, slug: string, detail: RunDetail | null): Rendered {
  const { org } = here;
  const base = `/orgs/${org.handle}`;
  const app = org.apps.find((a) => a.slug === slug);
  if (app === undefined || detail === null)
    return notFoundPage(here, org, {
      at: `${base}/logs`,
      title: "No such run",
      text: "Runs are kept for 14 days.",
      back: { label: "All logs", href: `${base}/logs` },
    });
  const { run, calls, spans, stack } = detail;
  const work = [
    ...calls.map((c) => ({
      name: c.op,
      about: c.error ?? c.detail ?? c.target ?? "",
      start: c.start,
      ms: c.ms,
      ok: c.error === null,
    })),
    ...spans.map((s) => ({
      name: s.name,
      about: "Timed by the app",
      start: s.start,
      ms: s.ms,
      ok: s.ok,
    })),
  ].toSorted((a, b) => a.start - b.start);
  const lines = linesOf(run);
  const facts: Fact[] = [
    [
      "State",
      run.ms === null ? (
        <State key="s" tone="info">
          Running
        </State>
      ) : run.ok ? (
        <State key="s" tone="success">
          Fine
        </State>
      ) : (
        <State key="s" tone="danger">
          Failed
        </State>
      ),
    ],
    ["Started", <When key="w" at={run.at} />],
    ...(run.ms === null ? [] : ([["Took", duration(run.ms)]] as Fact[])),
    ["Kind", KINDS[run.kind]],
    ...(run.status === null ? [] : ([["Status", String(run.status)]] as Fact[])),
    ["For", personIn(here, run.person)],
    ["Version", <Mono key="v">{run.version}</Mono>],
  ];
  return shell(here, org, {
    at: `${base}/logs`,
    crumbs: [
      { label: "Logs", href: `${base}/logs` },
      { label: appName(app.app, slug), href: `${base}/logs?app=${slug}` },
    ],
    title: run.name === "page" ? (run.path ?? "Page") : run.name,
    children: (
      <Page>
        <div className="fc-two">
          <div className="fc-col">
            {run.error === null ? null : (
              <Sect title={run.error.type} line={run.error.message}>
                {stack === null ? null : (
                  <LogView lines={stack.split("\n").map((text) => ({ text }))} />
                )}
              </Sect>
            )}
            {lines.length === 0 ? null : (
              <Sect title="What it wrote">
                <LogView lines={lines} />
              </Sect>
            )}
            <Sect title="What it asked">
              {work.length === 0 ? (
                <p className="fc-prose fg-muted">Nothing: it answered by itself.</p>
              ) : (
                <Rows
                  label="What it asked"
                  columns={[
                    { label: "Call" },
                    { label: "About", wide: true },
                    { label: "After", end: true },
                    { label: "Took", end: true },
                  ]}
                  rows={work.map((w, i) => ({
                    key: String(i),
                    name: <span className={w.ok ? "fg-mono" : "fg-mono fc-bad"}>{w.name}</span>,
                    cells: [
                      <span key="a" className="fc-clip fg-mono">
                        {w.about}
                      </span>,
                      duration(w.start),
                      duration(w.ms),
                    ],
                  }))}
                />
              )}
            </Sect>
          </div>
          <div className="fc-side">
            <Sect title="Run">
              <Facts items={facts} />
            </Sect>
          </div>
        </div>
      </Page>
    ),
  });
}

export interface AppErrors {
  app: string;
  slug: string;
  errors: ErrorGroup[];
}

/** The errors of every app, the same ones together, the latest first. */
export function errorsPage(here: OrgHere, found: AppErrors[]): Rendered {
  const { org, now } = here;
  const base = `/orgs/${org.handle}/logs`;
  const rows = found
    .flatMap((f) => f.errors.map((e) => ({ ...e, app: f.app, slug: f.slug })))
    .toSorted((a, b) => Date.parse(b.last_at) - Date.parse(a.last_at));
  return shell(here, org, {
    at: base,
    title: "Logs",
    views: <Views base={base} at="errors" />,
    children: (
      <Page>
        {rows.length === 0 ? (
          <Empty
            stamp="success"
            title="No error"
            text="An error an app did not expect shows here, the same ones together, for 90 days."
          />
        ) : (
          <Rows
            label="Errors"
            columns={[
              { label: "Error" },
              { label: "App", wide: true },
              { label: "Versions", wide: true },
              { label: "Times", end: true },
              { label: "Last", end: true },
            ]}
            rows={rows.map((e) => ({
              key: `${e.app}${e.fingerprint}`,
              ...(e.last_run === null
                ? {}
                : { href: `${base}/${e.slug}/${encodeURIComponent(e.last_run)}` }),
              mark: <Stamp name={appStamp(e.app)} size={20} />,
              name: (
                <span className="fc-clip-2">
                  <b>{e.type}</b> <span className="fg-muted">{e.message}</span>
                </span>
              ),
              cells: [
                appName(e.app, e.slug),
                <Mono key="v">
                  {e.first_version === e.last_version
                    ? e.last_version
                    : `${e.first_version} to ${e.last_version}`}
                </Mono>,
                count(e.count),
                <When key="w" at={e.last_at} now={now} />,
              ],
            }))}
          />
        )}
      </Page>
    ),
  });
}
