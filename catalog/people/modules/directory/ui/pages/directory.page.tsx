// The directory: people by team or in the org chart, and one of them beside.
import {
  Location01Icon,
  MoreHorizontalIcon,
  UserAdd01Icon,
  UserGroupIcon,
  UserMultipleIcon,
} from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useLocation } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import {
  EmptyView,
  FilterButton,
  FilterLine,
  type FilterField,
  type FilterValues,
} from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { Pills } from "@stackforge/ui/trame-marks";
import { useEffect, useState } from "react";

import { Face, Group, Row, Status } from "../../../../shared/ui/parts.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useApp, useRun, type Entry } from "../../../../shared/ui/store.tsx";
import type { addMembers } from "../../actions/add-members.action.ts";
import { AddDialog } from "../add-dialog.tsx";
import { OrgChart } from "../org-chart.tsx";
import { PersonPanel } from "../person-panel.tsx";

const NO_TEAM = "none";

function Directory() {
  const app = useApp();
  const { search } = useLocation();
  const chart = search.get("view") === "chart";
  const see = app.people.get(search.get("see") ?? "") ?? null;
  const [filters, setFilters] = useState<FilterValues>({});
  const [adding, setAdding] = useState(false);
  const members = useRun<typeof addMembers>("directory.addMembers");

  const groups = [...app.teams, { id: NO_TEAM, name: "No team yet" }];
  const teamOf = (person: Entry) => person.teamId ?? NO_TEAM;
  const sites = [...new Set(app.list.map((p) => p.site).filter(Boolean))].sort();
  const fields: FilterField[] = [
    {
      id: "team",
      label: "Team",
      icon: UserGroupIcon,
      options: app.teams.map((team) => ({ value: team.id, label: team.name })),
    },
    {
      id: "site",
      label: "Place",
      icon: Location01Icon,
      options: sites.map((site) => ({ value: site, label: site })),
    },
  ].filter((field) => field.options.length > 0);
  const kept = (person: Entry) =>
    (filters["team"]?.includes(teamOf(person)) ?? true) &&
    (filters["site"]?.includes(person.site) ?? true);
  const order = groups.flatMap((g) => app.list.filter((p) => teamOf(p) === g.id && kept(p)));

  const open = (id: string | null) => {
    const to = new URLSearchParams();
    if (chart) to.set("view", "chart");
    if (id) to.set("see", id);
    navigate(to.size > 0 ? `/people?${to}` : "/people", { replace: see !== null });
  };
  const move = (step: 1 | -1) => {
    const next = order[order.findIndex((p) => p.id === see?.id) + step];
    if (!next) return;
    open(next.id);
    document.getElementById(`person-${next.id}`)?.scrollIntoView({ block: "nearest" });
  };
  useEffect(() => {
    if (!see) return;
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.querySelector("[role=dialog], [role=menu], [role=listbox]")) return;
      if (event.target instanceof Element && event.target.closest("input, textarea")) return;
      const step = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 }[event.key] as 1 | -1 | undefined;
      if (!step) return;
      event.preventDefault();
      move(step);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });

  const addAll = () =>
    members.run({}, ({ added }) =>
      app.say(
        added === 0
          ? "Everyone is here already"
          : added === 1
            ? "1 person added"
            : `${added} people added`,
      ),
    );
  return (
    <Page
      title="Directory"
      views={
        <Pills
          label="View"
          value={chart ? "chart" : "list"}
          onChange={(view) => navigate(view === "chart" ? "/people?view=chart" : "/people")}
          options={[
            { value: "list", label: "People" },
            { value: "chart", label: "Org chart" },
          ]}
        />
      }
      actions={
        <>
          {fields.length > 0 ? (
            <FilterButton fields={fields} value={filters} onChange={setFilters} />
          ) : null}
          {app.hr ? (
            <>
              <ActionMenu
                align="end"
                trigger={<IconButton icon={MoreHorizontalIcon} label="More" size="sm" />}
                items={[
                  { id: "members", label: "Add the members", icon: UserMultipleIcon },
                  { id: "one", label: "Add someone who works here", icon: UserAdd01Icon },
                ]}
                onSelect={(id) => (id === "one" ? setAdding(true) : addAll())}
              />
              <Button size="sm" variant="primary" onClick={() => navigate("/arrivals?new=arrival")}>
                New<span className="fg-ap-word">arrival</span>
              </Button>
            </>
          ) : null}
        </>
      }
    >
      <div className="fg-ap-fill fg-ap-main">
        <FilterLine fields={fields} value={filters} onChange={setFilters} />
        {order.length === 0 ? (
          app.list.length > 0 ? (
            <EmptyView
              scene="search"
              title="Nobody matches"
              text="No one has these filters."
              action={
                <Button size="sm" onClick={() => setFilters({})}>
                  Clear the filters
                </Button>
              }
            />
          ) : (
            <EmptyView
              scene="parts"
              title="Nobody yet"
              text="The people of your company show here, by team."
              action={
                app.hr ? (
                  <Button disabled={members.pending} onClick={addAll}>
                    Add the members of the Organization
                  </Button>
                ) : undefined
              }
            />
          )
        ) : chart ? (
          <OrgChart
            see={see?.id ?? null}
            onSee={open}
            hit={Object.keys(filters).length > 0 ? new Set(order.map((p) => p.id)) : null}
          />
        ) : (
          <div className="fg-ap-scroll">
            {groups.map((group) => {
              const people = order.filter((p) => teamOf(p) === group.id);
              if (people.length === 0) return null;
              return (
                <Group key={group.id} title={group.name} count={people.length}>
                  {people.map((person) => (
                    <Row
                      key={person.id}
                      id={`person-${person.id}`}
                      className="pp-dir"
                      open={see?.id === person.id}
                      lead={<Face id={person.id} />}
                      title={person.name}
                      note={
                        <>
                          <span>{person.title}</span>
                          <span className="pp-w">{person.site}</span>
                        </>
                      }
                      onClick={() => open(see?.id === person.id ? null : person.id)}
                      end={<Status of={person} />}
                    />
                  ))}
                </Group>
              );
            })}
          </div>
        )}
      </div>
      {see ? <PersonPanel key={see.id} of={see} onSee={open} onMove={move} /> : null}
      {adding ? (
        <AddDialog
          onClose={() => setAdding(false)}
          onAdded={(id) => {
            setAdding(false);
            open(id);
          }}
        />
      ) : null}
    </Page>
  );
}

export const directoryPage = page(
  { name: "directory", path: "/people", title: "Directory", access: "read" },
  inPeople(Directory),
);
