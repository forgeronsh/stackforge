// The company in figures: who is here, for how long, and the days off taken in the year.
import { page } from "@stackforge/sdk";
import { Button } from "@stackforge/ui/button";

import { gap } from "../../../../shared/days.ts";
import { save } from "../../../../shared/ui/files.ts";
import { Group } from "../../../../shared/ui/parts.tsx";
import { hrOnly } from "../../../../shared/ui/hr-only.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useApp } from "../../../../shared/ui/store.tsx";
import { CONTRACT, csv, day } from "../../../../shared/ui/words.ts";
import { YearChart } from "../../../../shared/ui/year-chart.tsx";

function Reports() {
  const app = useApp();
  const { today, here } = app;
  const year = Number(today.slice(0, 4));
  const years = here.map((p) => gap(p.startOn, today) / 365.25);
  const mean = years.length > 0 ? years.reduce((sum, n) => sum + n, 0) / years.length : 0;
  const soon = app.list.filter((p) => p.startOn > today);
  const leaving = app.list.filter((p) => p.leaveOn !== null);
  const teams = [...app.teams, { id: null, name: "No team yet" }]
    .map((team) => ({ name: team.name, people: here.filter((p) => p.teamId === team.id).length }))
    .filter((team) => team.people > 0);
  const largest = Math.max(1, ...teams.map((team) => team.people));
  const exported = () =>
    save(
      `people-${today}.csv`,
      csv([
        ["Name", "Job title", "Team", "Manager", "Place", "Contract", "First day", "Last day"],
        ...app.list.map((p) => [
          p.name,
          p.title,
          app.team(p.teamId),
          app.people.get(p.managerId ?? "")?.name ?? "",
          p.site,
          p.contract ? CONTRACT[p.contract] : "",
          p.startOn,
          p.leaveOn ?? "",
        ]),
      ]),
    );
  return (
    <Page
      title="Reports"
      views={<span className="pp-sub">{year}</span>}
      actions={
        <Button size="sm" variant="ghost" onClick={exported}>
          Export the directory
        </Button>
      }
      className="pp-scrollpage"
    >
      <div className="pp-one">
        <div className="pp-bal">
          <div>
            <b>{here.length}</b>
            <span>people</span>
            <small>{soon.length > 0 ? `${soon.length} more to come` : "Nobody to come"}</small>
          </div>
          <div>
            <b>{Math.round(mean * 10) / 10}</b>
            <span>years here</span>
            <small>on average</small>
          </div>
          <div>
            <b>{leaving.length}</b>
            <span>{leaving.length === 1 ? "departure" : "departures"}</span>
            <small>
              {leaving[0] ? `${leaving[0].name}, ${day(leaving[0].leaveOn!, today)}` : "planned"}
            </small>
          </div>
        </div>
        <YearChart />
        <Group title="By team">
          {teams.map((team) => (
            <div className="pp-hb" key={team.name}>
              <span>{team.name}</span>
              <i style={{ width: `${(team.people / largest) * 60}%` }} />
              <b className="pp-num">{team.people}</b>
            </div>
          ))}
        </Group>
      </div>
    </Page>
  );
}

export const reportsPage = page(
  { name: "reports", path: "/reports", title: "Reports", access: "hr" },
  inPeople(hrOnly("Reports", Reports)),
);
