/**
 * The Usage page of an Organization: what the console can count today (members, apps, builds of the
 * month, what Claude did through the Organization's MCP address), and what waits for metering
 * (requests, compute, database and files, AI tokens), said as an empty state rather than as zeros.
 */
import type { ReactNode } from "react";
import { Empty, Facts, Grid, Heading, Stat, Stats, Tag } from "./console-ui.tsx";

/** The parts of a build this page reads (structurally the console's `UsageBuild`). */
export interface UsageBuild {
  app: string;
  state: string;
  createdAt: string;
}

/** The parts of an Organization this page reads (structurally the console's `UsageOrg`). */
export interface UsageOrg {
  handle: string;
  apps: { live: boolean }[];
  members: { disabled: boolean }[];
  invitations: unknown[];
  mcp: { connections: unknown[]; log: { at: number }[] };
}

/** The builds created in the month of `now` (UTC), among those the console knows. */
export function buildsOfMonth(builds: readonly UsageBuild[], now: number): UsageBuild[] {
  const month = new Date(now).toISOString().slice(0, 7);
  return builds.filter((b) => b.createdAt.startsWith(month));
}

/** What the Usage page counts, from what the console already holds. */
export function usageFigures(org: UsageOrg, builds: readonly UsageBuild[], now: number) {
  const month = buildsOfMonth(builds, now);
  const finished = month.filter((b) => b.state !== "failed" && b.state !== "cancelled");
  const day = now / 1000 - 86400;
  return {
    members: org.members.filter((m) => !m.disabled).length,
    appsLive: org.apps.filter((a) => a.live).length,
    appsTotal: org.apps.length,
    builds: month.length,
    buildsFailed: month.filter((b) => b.state === "failed").length,
    deployed: finished.length,
    connections: org.mcp.connections.length,
    mcpToday: org.mcp.log.filter((l) => l.at >= day).length,
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function UsagePage({
  org,
  builds,
  now,
}: {
  org: UsageOrg;
  builds: readonly UsageBuild[];
  now: number;
}): ReactNode {
  const base = `/orgs/${org.handle}`;
  const f = usageFigures(org, builds, now);
  const byApp = new Map<string, { builds: number; failed: number; last: string }>();
  for (const b of buildsOfMonth(builds, now)) {
    const row = byApp.get(b.app) ?? { builds: 0, failed: 0, last: "" };
    row.builds += 1;
    if (b.state === "failed") row.failed += 1;
    if (b.createdAt > row.last) row.last = b.createdAt;
    byApp.set(b.app, row);
  }
  return (
    <>
      <Stats>
        <Stat
          label="Members"
          value={String(f.members)}
          hint={plural(org.invitations.length, "invitation") + " waiting"}
          href={`${base}/settings/members`}
        />
        <Stat
          label="Apps live"
          value={String(f.appsLive)}
          hint={`of ${plural(f.appsTotal, "app")} installed`}
          href={`${base}/apps`}
        />
        <Stat
          label="Builds this month"
          value={String(f.builds)}
          hint={f.buildsFailed === 0 ? "None failed" : `${f.buildsFailed} failed`}
          href={`${base}/builds`}
        />
        <Stat
          label="Claude today"
          value={String(f.mcpToday)}
          hint={`${plural(f.connections, "connection")} to its MCP address`}
          href={`${base}/settings/mcp`}
        />
      </Stats>
      <Facts
        items={[
          ["This month", "0 €"],
          ["Plan", "Preview, nothing is billed"],
        ]}
      />
      <Heading title="Builds by app" />
      {byApp.size === 0 ? (
        <Empty
          stamp="builds"
          title="No build this month"
          text="An app deployed with stackforge deploy is counted here."
        />
      ) : (
        <Grid
          head={["App", "Builds", "Failed", "Last build"]}
          rows={[...byApp.entries()].map(([app, row]) => [
            <b key="a">{app}</b>,
            String(row.builds),
            row.failed === 0 ? (
              <Tag key="f">0</Tag>
            ) : (
              <Tag key="f" tone="red">
                {row.failed}
              </Tag>
            ),
            row.last.slice(0, 16).replace("T", " "),
          ])}
        />
      )}
      <Heading title="Metering" />
      <Empty
        stamp="usage"
        title="Not metered yet"
        text="Forgeron Cloud does not count what the apps consume yet, so nothing is shown rather than a zero."
        holds={[
          "Requests and compute, day by day",
          "Database and files, against the limits of its plan",
          "AI tokens, by app and by model",
          "Its monthly cap",
        ]}
      />
    </>
  );
}
