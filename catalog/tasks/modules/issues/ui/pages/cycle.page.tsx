// The cycle of a team: how it goes day by day, who has what, and its issues.
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Progress } from "@stackforge/ui/marks";
import { Pills } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { navigate, type ResultOf } from "@stackforge/sdk/pages";
import { useContext } from "react";

import type { TeamInfo } from "../../../../shared/ui/catalog.ts";
import {
  Listed,
  MOST,
  ShapeTools,
  useShape,
  useShow,
  type Conditions,
} from "../../../../shared/ui/listed.tsx";
import { dayIn, shortDay } from "../../../../shared/ui/model.ts";
import { PeopleContext, Who } from "../../../../shared/ui/people.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { AddIssue, Frame, Loading } from "../../../../shared/ui/shell.tsx";
import { forTeam } from "../../../../shared/ui/team-page.tsx";
import type { Item } from "../../../../shared/ui/use-tools.ts";
import type { listCycles } from "../../../planning/index.ts";
import type { cycleProgress } from "../../queries/cycle-progress.query.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";

type Cycle = ResultOf<typeof listCycles>["cycles"][number];
type Going = ResultOf<typeof cycleProgress>;

const DAY = 86_400_000;
const WIDTH = 300;
const HEIGHT = 84;

/** The last day of a cycle: it ends at midnight, when the next one starts. */
const lastDay = (cycle: Cycle, zone: string) => shortDay(dayIn(Date.parse(cycle.endsAt) - 1, zone));
const firstDay = (cycle: Cycle, zone: string) => shortDay(dayIn(cycle.startsAt, zone));

/** What was planned and what is done, day after day, against an even pace. */
function BurnUp({ cycle, going, zone }: { cycle: Cycle; going: Going; zone: string }) {
  const { days } = going;
  if (days.length < 2) return null;
  const start = Date.parse(dayIn(cycle.startsAt, zone));
  const length = Math.max(
    1,
    Math.round((Date.parse(cycle.endsAt) - Date.parse(cycle.startsAt)) / DAY) - 1,
  );
  const most = Math.max(1, ...days.map((d) => d.scope));
  const x = (day: string) =>
    Math.min(1, Math.max(0, Math.round((Date.parse(day) - start) / DAY) / length)) * WIDTH;
  const y = (value: number) => HEIGHT - (value / most) * HEIGHT;
  const path = (of: "scope" | "completed") =>
    days.map((d, i) => `${i ? "L" : "M"}${x(d.day).toFixed(1)} ${y(d[of]).toFixed(1)}`).join("");
  const last = days.at(-1)!;
  const left = `${(x(last.day) / WIDTH) * 100}%`;
  // Close to the right edge the words go before the line, not after it.
  const side = x(last.day) > WIDTH * 0.7 ? "" : undefined;
  return (
    <figure
      className="tk-burn"
      aria-label={`Done day by day: ${last.completed} of ${last.scope} on ${shortDay(last.day)}`}
    >
      <svg viewBox={`-2 -6 ${WIDTH + 4} ${HEIGHT + 8}`} preserveAspectRatio="none">
        <path className="g" d={`M0 ${HEIGHT}L${WIDTH} ${y(last.scope)}`} />
        <path
          className="a"
          d={`${path("completed")}L${x(last.day)} ${HEIGHT}L${x(days[0]!.day)} ${HEIGHT}Z`}
        />
        <path className="s" d={path("scope")} />
        <path className="d" d={path("completed")} />
      </svg>
      <span data-left={side} style={{ left, top: `${(y(last.scope) / HEIGHT) * 100}%` }}>
        {last.scope} planned
      </span>
      {(last.scope - last.completed) / most > 0.25 ? (
        <span data-left={side} style={{ left, top: `${(y(last.completed) / HEIGHT) * 100}%` }}>
          <b>{last.completed} done</b>
        </span>
      ) : null}
      <figcaption>
        <i>{firstDay(cycle, zone)}</i>
        <i>{lastDay(cycle, zone)}</i>
      </figcaption>
    </figure>
  );
}

function Load({ issues }: { issues: readonly Item[] }) {
  const people = useContext(PeopleContext);
  const byPerson = new Map<string | null, { done: number; total: number }>();
  for (const { assigneeId, family } of issues) {
    if (family === "canceled" || family === "duplicate") continue;
    const load = byPerson.get(assigneeId) ?? { done: 0, total: 0 };
    load.total += 1;
    if (family === "completed") load.done += 1;
    byPerson.set(assigneeId, load);
  }
  const most = [...byPerson].sort((a, b) => b[1].total - a[1].total).slice(0, 4);
  return (
    <div className="tk-load" aria-label="Who has what">
      {most.map(([id, { done, total }]) => (
        <div key={id}>
          <Who id={id} size={16} />
          <span>{people.name(id).split(" ")[0]}</span>
          <Progress
            aria-label={`${people.name(id)}: ${done} of ${total} done`}
            value={(done / total) * 100}
          />
          <small>
            {done}/{total}
          </small>
        </div>
      ))}
    </div>
  );
}

function Head(props: { show: string; cycle: Cycle; issues: readonly Item[]; zone: string }) {
  const { cycle, issues, show, zone } = props;
  const going = useRead<typeof cycleProgress>(
    "issues.cycleProgress",
    { cycleId: cycle.id },
    { live: "issues" },
  ).data;
  if (!going) return null;
  if (show === "last") {
    // What was not done has moved to the next cycle: the last day noted remembers it.
    const end = going.days.at(-1) ?? going;
    return (
      <p className="fg-ap-lead tk-cyc-1">
        Ended on {lastDay(cycle, zone)}.{" "}
        {end.scope > 0
          ? `${end.completed} of ${end.scope} ${going.unit} were done${end.completed < end.scope ? ", the others moved to the next cycle" : ""}.`
          : "Nothing was planned."}
      </p>
    );
  }
  if (show === "next") {
    const share = going.capacity ? Math.round((going.scope / going.capacity) * 100) : null;
    return (
      <p className="fg-ap-lead tk-cyc-1">
        Starts on {firstDay(cycle, zone)}. {going.scope || "No"} {going.unit} planned
        {share === null ? "" : `, about ${share} % of a usual cycle`}.
      </p>
    );
  }
  const left = Math.max(0, Math.ceil((Date.parse(cycle.endsAt) - Date.now()) / DAY));
  return (
    <div className="tk-cyc">
      <dl className="tk-figs">
        <div>
          <dt>Done</dt>
          <dd>
            {going.completed}
            <small>
              of {going.scope}
              {going.unit === "points" ? " points" : ""}
            </small>
          </dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>{going.started}</dd>
        </div>
        <div>
          <dt>Days left</dt>
          <dd>{left}</dd>
        </div>
      </dl>
      <BurnUp cycle={cycle} going={going} zone={zone} />
      <Load issues={issues} />
    </div>
  );
}

function CyclePage({ team }: { team: TeamInfo }) {
  const shape = useShape();
  const zone = team.settings.timezone;
  const [show, setShow] = useShow(["current", "next", "last"]);
  const found = useRead<typeof listCycles>("planning.cycles", { teamId: team.id });
  const cycles = found.data?.cycles ?? [];
  const now = new Date().toISOString();
  const cycle =
    show === "current"
      ? cycles.find((c) => c.id === found.data?.currentId)
      : show === "next"
        ? cycles.findLast((c) => c.startsAt > now)
        : cycles.find((c) => c.endsAt <= now);
  const conditions: Conditions = { cycleIds: [cycle?.id ?? "none"] };
  const issues = useRead<typeof listIssues>(
    "issues.list",
    cycle ? { teamId: team.id, ...conditions, limit: MOST } : { teamId: "none" },
    { live: "issues" },
  );
  const backlog = (
    <Button onClick={() => navigate(`/teams/${team.key}?show=backlog`)}>Open the backlog</Button>
  );
  return (
    <Frame
      start={{ teamId: team.id, cycleId: show === "last" ? null : (cycle?.id ?? null) }}
      people={issues.data?.map((i) => i.assigneeId) ?? []}
      title={
        <>
          <b>{cycle?.name ?? (cycle ? `Cycle ${cycle.number}` : "Cycle")}</b>
          {team.settings.cycles.enabled || cycles.length > 0 ? (
            <Pills
              label="Which cycle"
              value={show}
              onChange={setShow}
              options={[
                { value: "current", label: "Current" },
                { value: "next", label: "Next" },
                { value: "last", label: "Last" },
              ]}
            />
          ) : null}
          {cycle ? (
            <span className="tk-sub">
              {firstDay(cycle, zone)} to {lastDay(cycle, zone)}
            </span>
          ) : null}
        </>
      }
      actions={
        <>
          <ShapeTools shape={shape} teamIds={[team.id]} />
          <AddIssue />
        </>
      }
    >
      {!found.data ? (
        <Loading error={found.error} loading={found.loading} />
      ) : cycle ? (
        <Listed
          key={cycle.id}
          top={
            issues.data?.length ? (
              <Head zone={zone} show={show} cycle={cycle} issues={issues.data} />
            ) : null
          }
          issues={issues.data}
          shape={shape}
          teamIds={[team.id]}
          teamId={team.id}
          conditions={conditions}
          empty={
            <EmptyView
              scene="tray"
              title={show === "last" ? "Nothing left here" : "Nothing planned yet"}
              text={
                show === "last"
                  ? "The issues of this cycle are archived."
                  : "Give issues of the backlog this cycle."
              }
              action={backlog}
            />
          }
        />
      ) : team.settings.cycles.enabled ? (
        <EmptyView
          scene="tray"
          title={`No ${show} cycle`}
          text={
            show === "last" ? "The first one is not over yet." : "The next one starts by itself."
          }
          action={backlog}
        />
      ) : (
        <EmptyView
          scene="parts"
          title="No cycles in this team"
          text="Work in short periods with a planned list."
          action={
            <Button onClick={() => navigate(`/teams/${team.key}/settings`)}>
              Open the settings
            </Button>
          }
        />
      )}
    </Frame>
  );
}

export const cyclePage = page(
  { name: "cycle", path: "/teams/:team/cycle", title: "Cycle", access: "read" },
  forTeam(CyclePage),
);
