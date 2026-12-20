// The cycles of a team: the current one with its progress, the upcoming and the past ones.
import { Badge } from "@stackforge/ui/badge";
import { ProgressRing } from "@stackforge/ui/trame-marks";
import { Select } from "@stackforge/ui/select";
import { page } from "@stackforge/sdk";
import { useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { IssueGroups } from "../../../../shared/ui/issues.tsx";
import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { listCycles } from "../../../planning/index.ts";
import type { listTeams } from "../../../teams/index.ts";
import type { cycleProgress } from "../../queries/cycle-progress.query.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";

const day = (at: string) =>
  new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });

function Current(props: { cycleId: string; title: string }) {
  const progress = useQuery<typeof cycleProgress>("issues.cycleProgress", {
    cycleId: props.cycleId,
  });
  const issues = useQuery<typeof listIssues>("issues.list", {
    cycleIds: [props.cycleId],
    limit: 500,
  });
  const p = progress.data;
  return (
    <>
      <div className="fg-slab fg-ws-card fg-ws-line" style={{ padding: 14, gap: 16 }}>
        <ProgressRing
          value={p ? Math.round((p.completed / Math.max(p.scope, 1)) * 100) : 0}
          label={props.title}
        />
        <b>{props.title}</b>
        <span className="fg-muted">
          <b>{p?.scope ?? 0}</b> {p?.unit ?? "issues"} in scope
        </span>
        <span className="fg-muted">
          <b>{p?.started ?? 0}</b> started
        </span>
        <span className="fg-muted">
          <b>{p?.completed ?? 0}</b> done
        </span>
        <span className="fg-muted">
          <b>{p?.success ?? 0}%</b> success
        </span>
        {p?.capacity != null ? (
          <span className="fg-muted">
            <b>{p.capacity}</b> capacity
          </span>
        ) : null}
      </div>
      {issues.data ? (
        <div className="fg-slab" style={{ overflow: "hidden" }}>
          <IssueGroups issues={issues.data} />
        </div>
      ) : null}
    </>
  );
}

function Cycles() {
  const teams = useQuery<typeof listTeams>("teams.list", {});
  const [chosen, setChosen] = useState("");
  const teamId = chosen || teams.data?.[0]?.id || "";
  const cycles = useQuery<typeof listCycles>("planning.cycles", { teamId });
  const list = cycles.data?.cycles ?? [];
  const current = list.find((c) => c.id === cycles.data?.currentId);
  return (
    <Shell
      title={<b>Cycles</b>}
      tools={
        <Select
          aria-label="Team"
          value={teamId}
          onChange={(event) => setChosen(event.target.value)}
          options={(teams.data ?? []).map((t) => ({ value: t.id, label: `${t.key} · ${t.name}` }))}
        />
      }
    >
      <Loading error={cycles.error} loading={cycles.loading && !cycles.data} />
      {cycles.data && list.length === 0 ? (
        <Empty
          scene="parts"
          title="No cycles"
          description="Turn cycles on in the team's settings to plan work in sprints."
        />
      ) : null}
      {current ? <Current cycleId={current.id} title={`Cycle ${current.number}`} /> : null}
      {list.length > 0 ? (
        <div className="fg-ws-cards">
          {list.map((cycle) => (
            <div key={cycle.id} className="fg-slab">
              <span className="fg-b-row">
                <b>{cycle.name || `Cycle ${cycle.number}`}</b>
                <span className="fg-sp">
                  {cycle.id === current?.id ? (
                    <Badge tone="strong">Current</Badge>
                  ) : cycle.completedAt ? (
                    <Badge variant="outline">Done</Badge>
                  ) : null}
                </span>
              </span>
              <span className="fg-faint">
                {day(cycle.startsAt)} to {day(cycle.endsAt)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </Shell>
  );
}

export const cyclesPage = page(
  { name: "cycles", path: "/cycles", title: "Cycles", access: "read" },
  Cycles,
);
