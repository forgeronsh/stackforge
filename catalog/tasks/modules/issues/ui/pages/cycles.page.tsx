// The cycles of a team: the current one with its progress, the upcoming and the past ones.
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ProgressRing,
  Select,
} from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { IssueGroups } from "../../../../shared/ui/issues.tsx";
import { Loading, Shell } from "../../../../shared/ui/shell.tsx";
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
      <div className="tk-pad tk-stat">
        <ProgressRing
          value={p ? Math.round((p.completed / Math.max(p.scope, 1)) * 100) : 0}
          label={props.title}
        />
        <span>
          <b>{p?.scope ?? 0}</b> {p?.unit ?? "issues"} in scope
        </span>
        <span>
          <b>{p?.started ?? 0}</b> started
        </span>
        <span>
          <b>{p?.completed ?? 0}</b> done
        </span>
        <span>
          <b>{p?.success ?? 0}%</b> success
        </span>
        {p?.capacity != null ? (
          <span>
            <b>{p.capacity}</b> capacity
          </span>
        ) : null}
      </div>
      {issues.data ? <IssueGroups issues={issues.data} /> : null}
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
      title="Cycles"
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
        <div className="tk-pad">
          <EmptyState
            variant="hatch"
            title="No cycles"
            description="Turn cycles on in the team's settings to plan work in sprints."
          />
        </div>
      ) : null}
      {current ? <Current cycleId={current.id} title={`Cycle ${current.number}`} /> : null}
      <div className="tk-cards">
        {list.map((cycle) => (
          <Card key={cycle.id} size="sm">
            <CardHeader>
              <CardTitle>
                {cycle.name || `Cycle ${cycle.number}`}{" "}
                {cycle.id === current?.id ? (
                  <Badge tone="info">Current</Badge>
                ) : cycle.completedAt ? (
                  <Badge>Done</Badge>
                ) : null}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {day(cycle.startsAt)} → {day(cycle.endsAt)}
            </CardContent>
          </Card>
        ))}
      </div>
    </Shell>
  );
}

export const cyclesPage = page(
  { name: "cycles", path: "/cycles", title: "Cycles", access: "read" },
  Cycles,
);
