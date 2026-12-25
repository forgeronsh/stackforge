/** The builds of an Organization: what each deploy did, phase by phase, with what it wrote. */
import { ArrowRight01Icon } from "@forgeron/icons";
import type { Deploy, DeployEvent } from "@stackforge/contracts/deploy";
import { Icon } from "@stackforge/ui/icon";
import { LogView } from "@stackforge/ui/log-view";
import { Status } from "@stackforge/ui/status";
import { TimelinePips, type TimelineState } from "@stackforge/ui/timeline";
import type { ReactNode } from "react";

import { appName, appStamp, duration } from "./console-facts.ts";
import type { BuildSummary, OrgHere } from "./console-model.ts";
import { adminUrl } from "./console-overview.tsx";
import { notFoundPage, shell } from "./console-shell.tsx";
import {
  BuildState,
  Empty,
  Facts,
  Line,
  List,
  Mono,
  More,
  Out,
  Page,
  Rows,
  Sect,
  When,
  type Fact,
} from "./console-ui.tsx";
import type { Rendered } from "./sign-in-page.tsx";
import { Stamp } from "./stamps.tsx";

/** The builds of an Organization, newest first. */
export function buildsPage(here: OrgHere, builds: BuildSummary[]): Rendered {
  const { org, now } = here;
  const base = `/orgs/${org.handle}/builds`;
  return shell(here, org, {
    at: base,
    title: "Builds",
    children: (
      <Page>
        {builds.length === 0 ? (
          <Empty
            stamp="builds"
            title="No build yet"
            text={
              <>
                An app sent with <code className="fg-mono">stackforge deploy</code> is built and
                sealed here before it goes live.
              </>
            }
          />
        ) : (
          <Rows
            label="Builds"
            columns={[
              { label: "App" },
              { label: "State" },
              { label: "What happened", wide: true },
              { label: "By", wide: true },
              { label: "When", end: true },
            ]}
            rows={builds.map((b) => ({
              key: b.id,
              href: `${base}/${b.id}`,
              mark: <Stamp name={appStamp(b.app)} size={20} />,
              name: (
                <>
                  {appName(b.app)}{" "}
                  {b.version === undefined ? null : (
                    <span className="fg-mono fg-muted">{b.version}</span>
                  )}
                </>
              ),
              cells: [
                <BuildState key="s" state={b.state} />,
                <span key="e" className="fc-clip">
                  {b.error ??
                    (b.state === "live"
                      ? `Took ${duration(Date.parse(b.updatedAt) - Date.parse(b.createdAt))}`
                      : "")}
                </span>,
                <span key="b" className="fg-muted">
                  {b.by}
                </span>,
                <When key="w" at={b.createdAt} now={now} />,
              ],
            }))}
          />
        )}
      </Page>
    ),
  });
}

const PHASES: Record<string, string> = {
  upload: "Upload",
  "install-deps": "Install dependencies",
  analyze: "Analyze",
  build: "Build",
  seal: "Seal",
  check: "Check",
  migrate: "Migrate",
  install: "Install",
};
const PHASE_STATES: Record<Deploy["steps"][number]["state"], TimelineState> = {
  done: "done",
  running: "current",
  failed: "declined",
  pending: "todo",
  skipped: "skipped",
};
const FINAL = new Set<Deploy["state"]>(["live", "failed", "cancelled", "superseded"]);

/** One phase: a line, that opens into what it found and what it wrote. */
function Phase({
  step,
  events,
  now,
}: {
  step: Deploy["steps"][number];
  events: DeployEvent[];
  now: number;
}) {
  const state = PHASE_STATES[step.state];
  const mine = events.filter((e) => "step" in e && e.step === step.name);
  const lines = mine.flatMap((e) =>
    e.type === "log"
      ? [
          {
            time: e.at.slice(11, 19),
            text: e.line,
            level: e.stream === "stderr" ? ("warn" as const) : ("info" as const),
          },
        ]
      : [],
  );
  const found = mine.flatMap((e) => (e.type === "diagnostics" ? e.diagnostics : []));
  const took =
    step.startedAt === undefined
      ? ""
      : duration(
          (step.endedAt === undefined ? now : Date.parse(step.endedAt)) -
            Date.parse(step.startedAt),
        );
  const head: ReactNode = (
    <>
      <span className="fg-build-mark" />
      <span className="fg-grow">{PHASES[step.name] ?? step.name}</span>
      <span className="fg-mono fg-faint">{step.state === "skipped" ? "Skipped" : took}</span>
    </>
  );
  if (lines.length + found.length === 0)
    return (
      <div className="fg-build-phase" data-state={state}>
        <div className="fc-phase-row">
          <Icon icon={ArrowRight01Icon} size={10} variant="mono" style={{ visibility: "hidden" }} />
          {head}
        </div>
      </div>
    );
  return (
    <details
      className="fg-build-phase"
      data-state={state}
      {...(step.state === "failed" || step.state === "running" ? { open: true } : {})}
    >
      <summary>
        <Icon icon={ArrowRight01Icon} size={10} variant="mono" />
        {head}
      </summary>
      {found.map((d, i) => (
        <p key={i} className="fc-found">
          <b className="fg-mono">{d.code ?? d.rule}</b> {d.message}
          {d.location == null ? null : (
            <span className="fg-mono fg-faint">
              {" "}
              {d.location.path}
              {d.location.line == null ? "" : `:${d.location.line}`}
            </span>
          )}
        </p>
      ))}
      {lines.length === 0 ? null : <LogView lines={lines} />}
    </details>
  );
}

const VIA: Record<Deploy["requestedBy"]["via"], string> = {
  workstation: "A terminal",
  ci: "Continuous integration",
  "service-key": "A service key",
};

/** What a deploy waits for, and from whom. */
function waitingOf(deploy: Deploy): { title: string; sub: string } | null {
  switch (deploy.state) {
    case "waiting-seal":
      return {
        title: "It waits for its developer's seal",
        sub: "stackforge deploy asks for it in their terminal.",
      };
    case "waiting-confirmation": {
      const n = deploy.needs?.confirm?.migrations.length ?? 0;
      return {
        title: `It removes data: ${n} change${n === 1 ? "" : "s"} to confirm`,
        sub: "Its developer confirms them in their terminal.",
      };
    }
    case "waiting-approval":
      return {
        title: "It asks for more access",
        sub: (deploy.needs?.approval?.added ?? []).join(", ") || "An admin approves it.",
      };
    default:
      return null;
  }
}

/** One build. While it runs, the page loads itself again every two seconds. */
export function buildPage(
  here: OrgHere,
  detail: { deploy: Deploy; events: DeployEvent[] } | null,
): Rendered {
  const { org, now } = here;
  const base = `/orgs/${org.handle}`;
  if (detail === null)
    return notFoundPage(here, org, {
      at: `${base}/builds`,
      title: "No such build",
      text: "This Organization has no build with this number.",
      back: { label: "All builds", href: `${base}/builds` },
    });
  const { deploy, events } = detail;
  const running = !FINAL.has(deploy.state);
  const app = org.apps.find((a) => a.app === deploy.app);
  const name = appName(deploy.app, app?.slug);
  const took = (running ? now : Date.parse(deploy.updatedAt)) - Date.parse(deploy.createdAt);
  const waiting = waitingOf(deploy);
  const admin = adminUrl(org);
  const facts: Fact[] = [
    ["State", <BuildState key="s" state={deploy.state} />],
    ["Phases", <TimelinePips key="p" states={deploy.steps.map((s) => PHASE_STATES[s.state])} />],
    [running ? "Running for" : "Took", duration(took)],
    ["Started", <When key="w" at={deploy.createdAt} />],
    ["By", deploy.requestedBy.identity],
    ["From", VIA[deploy.requestedBy.via]],
    ...(deploy.kind === "rollback" ? ([["Kind", "Back to an older version"]] as Fact[]) : []),
    ...(deploy.bundle === undefined
      ? []
      : ([["Digest", <Mono key="d">{`${deploy.bundle.digest.slice(0, 19)}…`}</Mono>]] as Fact[])),
  ];
  return shell(here, org, {
    at: `${base}/builds`,
    crumbs: [{ label: "Builds", href: `${base}/builds` }],
    title: deploy.version === undefined ? name : `${name} ${deploy.version}`,
    ...(running ? { refresh: 2 } : {}),
    children: (
      <Page>
        <div className="fc-two">
          <div className="fc-col">
            {deploy.error === undefined && waiting === null ? null : (
              <List>
                {deploy.error === undefined ? null : (
                  <Line
                    mark={<Status tone="danger" label="" />}
                    title={deploy.error.message}
                    sub={
                      <>
                        <Mono>{deploy.error.code}</Mono>
                        {app?.live === true ? `, version ${app.version ?? ""} stays live` : ""}
                      </>
                    }
                  />
                )}
                {waiting === null ? null : (
                  <Line
                    mark={<Status tone="warning" label="" />}
                    title={waiting.title}
                    sub={waiting.sub}
                    {...(deploy.state === "waiting-approval" && admin !== undefined
                      ? { end: <Out href={admin}>Administration</Out> }
                      : {})}
                  />
                )}
              </List>
            )}
            <div className="fc-phases">
              {deploy.steps.map((s) => (
                <Phase key={s.name} step={s} events={events} now={now} />
              ))}
            </div>
          </div>
          <div className="fc-side">
            <Sect title="Build">
              <Facts items={facts} />
            </Sect>
            {app === undefined ? null : (
              <Sect title="See also">
                <div className="fc-links">
                  <More href={`${base}/hosting/apps/${app.slug}`}>How {name} is hosted</More>
                  <More href={`${base}/logs?app=${app.slug}`}>Its logs</More>
                </div>
              </Sect>
            )}
          </div>
        </div>
      </Page>
    ),
  });
}
