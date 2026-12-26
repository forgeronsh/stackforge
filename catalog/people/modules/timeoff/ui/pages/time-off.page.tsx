// Time off: one's own, and the calendar of the teams.
import { ArrowLeft01Icon, ArrowRight01Icon, Cancel01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useLocation } from "@stackforge/sdk/pages";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { Pills } from "@stackforge/ui/trame-marks";
import { useState } from "react";

import { addDays, gap } from "../../../../shared/days.ts";
import { Balance, Group, KindIcon, Row, State } from "../../../../shared/ui/parts.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useApp, useRun, type OwnLeave } from "../../../../shared/ui/store.tsx";
import { count, first, KIND, span } from "../../../../shared/ui/words.ts";
import type { cancel } from "../../actions/cancel.action.ts";
import { TeamCalendar } from "../team-calendar.tsx";

const monday = (day: string): string =>
  addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

function TimeOff() {
  const app = useApp();
  const { search } = useLocation();
  const team = search.get("view") === "calendar" || app.me === null;
  const see = search.get("see");
  const now = monday(app.today);
  const [start, setStart] = useState(() => {
    const leave = [...app.waiting, ...(app.mine?.leaves ?? [])].find((l) => l.id === see);
    // A time off further than what the calendar shows opens on its own week.
    return leave && gap(now, leave.to) > 34 ? monday(leave.from) : now;
  });
  const [scope, setScope] = useState(app.hr || !app.me?.teamId ? "all" : "near");

  const every = [...app.teams.map((t) => t.id), null];
  const near = every.filter(
    (id) =>
      (id !== null && id === app.me?.teamId) ||
      app.list.some((p) => p.teamId === id && app.above(p.id)),
  );
  const shown = scope === "all" ? every : scope === "near" ? near : [scope];
  return (
    <Page
      title="Time off"
      views={
        app.me ? (
          <Pills
            label="Whose"
            value={team ? "team" : "mine"}
            onChange={(view) => navigate(view === "team" ? "/time-off?view=calendar" : "/time-off")}
            options={[
              { value: "mine", label: "Mine" },
              { value: "team", label: "Calendar" },
            ]}
          />
        ) : undefined
      }
      actions={
        <>
          {team ? (
            <>
              <span className="fg-ap-not-phone">
                <SelectMenu
                  label="Teams"
                  variant="chip"
                  value={scope}
                  onChange={(value) => setScope(value ?? "all")}
                  options={[
                    ...(near.length > 0
                      ? [{ value: "near", label: app.manager ? "My team" : "Around me" }]
                      : []),
                    { value: "all", label: "Everyone" },
                    ...app.teams.map((t) => ({ value: t.id, label: t.name })),
                  ]}
                />
              </span>
              <IconButton
                icon={ArrowLeft01Icon}
                size="sm"
                label="Two weeks before"
                onClick={() => setStart(addDays(start, -14))}
              />
              <span className="fg-ap-not-phone">
                <Button size="sm" variant="ghost" onClick={() => setStart(now)}>
                  Today
                </Button>
              </span>
              <IconButton
                icon={ArrowRight01Icon}
                size="sm"
                label="Two weeks after"
                onClick={() => setStart(addDays(start, 14))}
              />
            </>
          ) : null}
          {app.me ? (
            <Button size="sm" variant="primary" onClick={() => app.ask({ from: null, to: null })}>
              Ask<span className="fg-ap-word">for time off</span>
            </Button>
          ) : null}
        </>
      }
    >
      {team ? <TeamCalendar start={start} teams={shown} see={see} /> : <Mine />}
    </Page>
  );
}

function Mine() {
  const app = useApp();
  const { run } = useRun<typeof cancel>("timeoff.cancel");
  if (!app.mine) return null;
  const { rules, left, leaves } = app.mine;
  const boss = rules.decide === "manager" ? app.people.get(app.me?.managerId ?? "") : undefined;
  const next = leaves.filter((l) => l.to >= app.today).reverse();
  const past = leaves.filter((l) => l.to < app.today);
  const line = (leave: OwnLeave) => {
    const when = span(leave.from, leave.to, app.today);
    return (
      <Row
        key={leave.id}
        lead={<KindIcon kind={leave.kind} />}
        title={when}
        note={[KIND[leave.kind ?? "paid"], count(leave.days, "day"), leave.answer]
          .filter(Boolean)
          .join(", ")}
        end={
          <>
            <State of={leave.state} waits={boss ? first(boss.name) : "HR"} />
            {leave.from > app.today && leave.state !== "declined" ? (
              <IconButton
                icon={Cancel01Icon}
                size="sm"
                label={`Cancel ${when}`}
                onClick={() =>
                  run({ id: leave.id }, () =>
                    app.say("Cancelled", when, () => run({ id: leave.id, undo: true })),
                  )
                }
              />
            ) : null}
          </>
        }
      />
    );
  };
  return (
    <div className="pp-scrollpage">
      <div className="pp-one">
        <Balance
          left={left}
          notes={{
            paid: `${rules.paidPerMonth} more each month`,
            rtt: `${rules.rttPerYear} for the year${rules.rttLost ? ", lost after Dec 31" : ""}`,
          }}
        />
        <Group title="Next">
          {next.length > 0 ? (
            next.map(line)
          ) : (
            <EmptyView
              scene="parts"
              title="Nothing booked"
              text="Ask for days with the button above."
            />
          )}
        </Group>
        {past.length > 0 ? <Group title="Before">{past.map(line)}</Group> : null}
      </div>
    </div>
  );
}

export const timeOffPage = page(
  { name: "time-off", path: "/time-off", title: "Time off", access: "read" },
  inPeople(TimeOff),
);
