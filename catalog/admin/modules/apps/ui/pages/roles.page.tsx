// Roles and permissions: the roles of the Organization, then the roles each app declares in its
// code and who has each one; Compare puts every team against every app. A role is changed on
// the app's page (Access) or the team's.
import { AppMark } from "@stackforge/ui/blocks/workspace";
import { Badge } from "@stackforge/ui/badge";
import { Segmented } from "@stackforge/ui/controls";
import { Table } from "@stackforge/ui/table";
import { page } from "@stackforge/sdk";
import { Link, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import type { listTeams } from "../../../people/index.ts";
import { grantOf, subjectLabel, type AppView, type Grant } from "../../../../shared/ui/roles.ts";
import { Empty, Head, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { listApps } from "../../queries/list-apps.query.ts";

/** A grant, in words, with the app's labels. */
function grantLabel(app: AppView, grant: Grant | null): string {
  if (grant === null || grant.kind === "none") return "No access";
  if (grant.kind === "all") return "Every level";
  if (grant.kind === "profile")
    return app.profiles.find((p) => p.name === grant.profile)?.label ?? grant.profile;
  return `Custom: ${grant.levels.join(", ")}`;
}

/** Who has this role of the app: the subjects whose grant is it. */
const holders = (app: AppView, profile: string) =>
  app.access
    .filter((line) => line.grant.kind === "profile" && line.grant.profile === profile)
    .map((line) => line.subject);

function AppRoles(props: { app: AppView; teams: Map<string, string> }) {
  const { app, teams } = props;
  const every = app.access.filter((line) => line.grant.kind === "all").map((l) => l.subject);
  return (
    <div className="fg-slab fg-ws-card">
      <Link to={`/apps/${app.id}`} className="fg-ws-row-link">
        <AppMark app={{ name: app.name }} size={24} system={app.app_id === "forgeron.admin"} />
        <b>{app.name}</b>
        <span className="fg-faint fg-mono">{app.app_id}</span>
        <span className="fg-sp fg-faint">
          {app.profiles.length === 0
            ? "No role in its code"
            : `${app.profiles.length} ${app.profiles.length === 1 ? "role" : "roles"} from its code`}
        </span>
      </Link>
      <Table
        columns={[
          { key: "role", header: "Role", render: (row: Row) => <b>{row.role}</b> },
          {
            key: "levels",
            header: "Access levels",
            render: (row: Row) => <span className="fg-mono fg-faint">{row.levels}</span>,
          },
          {
            key: "who",
            header: "Who has it",
            render: (row: Row) =>
              row.who.length === 0 ? (
                <span className="fg-faint">Nobody</span>
              ) : (
                <span className="fg-b-row">
                  {row.who.map((s) => (
                    <Badge key={s} variant="outline">
                      {subjectLabel(s, teams)}
                    </Badge>
                  ))}
                </span>
              ),
          },
        ]}
        rows={[
          ...app.profiles.map((p) => ({
            id: p.name,
            role: p.default ? `${p.label} (default)` : p.label,
            levels: p.levels.join(" "),
            who: holders(app, p.name),
          })),
          { id: "*all", role: "Every level", levels: app.levels.join(" "), who: every },
        ]}
        rowKey={(row: Row) => row.id}
      />
    </div>
  );
}

interface Row {
  id: string;
  role: string;
  levels: string;
  who: string[];
}

function Compare(props: { apps: AppView[]; teams: Array<{ id: string; name: string }> }) {
  const subjects = [
    { subject: "everyone", name: "Everyone" },
    ...props.teams.map((t) => ({ subject: `team:${t.id}`, name: t.name })),
  ];
  return (
    <div className="fg-slab fg-ws-card" style={{ overflowX: "auto" }}>
      <table className="fg-table">
        <thead>
          <tr>
            <th className="fg-table-head">Team</th>
            {props.apps.map((app) => (
              <th key={app.id} className="fg-table-head">
                {app.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {subjects.map((s) => (
            <tr key={s.subject}>
              <td className="fg-table-cell">
                <b>{s.name}</b>
              </td>
              {props.apps.map((app) => {
                const label = grantLabel(app, grantOf(app.access, s.subject));
                return (
                  <td
                    key={app.id}
                    className={label === "No access" ? "fg-table-cell fg-faint" : "fg-table-cell"}
                  >
                    {label}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Roles() {
  const apps = useQuery<typeof listApps>("apps.list", {});
  const teams = useQuery<typeof listTeams>("people.teams", {});
  const [view, setView] = useState("roles");
  const list = apps.data ?? [];
  const teamList = teams.data?.teams ?? [];
  const names = new Map(teamList.map((t) => [t.id, t.name]));
  return (
    <Shell
      title="Roles and permissions"
      tools={
        <Segmented
          label="View"
          value={view}
          onChange={setView}
          options={[
            { value: "roles", label: "Roles" },
            { value: "compare", label: "Compare" },
          ]}
        />
      }
    >
      <Head
        title="Roles and permissions"
        sub="Each app declares its roles in its code. A team gets a role in each app; a person gets teams."
      />
      <Loading
        error={apps.error ?? teams.error}
        loading={(apps.loading && !apps.data) || (teams.loading && !teams.data)}
      />
      {view === "roles" ? (
        <>
          <div className="fg-slab fg-ws-card">
            <b>Organization</b>
            <span className="fg-b-row">
              <Badge tone="info">Admin</Badge>
              <span className="fg-muted">
                The admin team: every level of every app, and Administration.
              </span>
            </span>
            <span className="fg-b-row">
              <Badge>Member</Badge>
              <span className="fg-muted">
                Everyone else: what Everyone gets in each app, then what their teams get.
              </span>
            </span>
          </div>
          {apps.data && list.length === 0 ? (
            <Empty
              scene="tray"
              title="No app yet"
              description="Deploy an app: its roles show up here."
            />
          ) : null}
          {list.map((app) => (
            <AppRoles key={app.id} app={app} teams={names} />
          ))}
        </>
      ) : (
        <Compare apps={list} teams={teamList} />
      )}
    </Shell>
  );
}

export const rolesPage = page(
  { name: "roles", path: "/roles", title: "Roles and permissions", access: "read" },
  Roles,
);
