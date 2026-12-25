// Roles: which role each team has in each app, in one table; or app by app, what a role lets do
// and who has it.
import { Cancel01Icon, Tick01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { Link, navigate, useParams } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Icon } from "@stackforge/ui/icon";

import { useSetAccess } from "../../../../shared/ui/access.ts";
import {
  ADMIN_TEAM,
  EVERYONE,
  active,
  givenApps,
  grantOf,
  inTeam,
  isAdmin,
  levelWords,
  people,
  personName,
  roleName,
  rolesOf,
  subjectName,
  valueOf,
  ways,
  type AppView,
  type Org,
  type PersonView,
} from "../../../../shared/ui/org.ts";
import { Fact, Mark, Panel, Part, RolePick } from "../../../../shared/ui/parts.tsx";
import { Administration, Page, useHere } from "../../../../shared/ui/shell.tsx";

/** The address of the roles of the Organization itself, where an app's has its label. */
const ORG = "_";

/** A role as the page says it: what it lets do, what it does not, who has it. */
interface Role {
  id: string;
  name: string;
  can: string[];
  not: string[];
  holders: PersonView[];
  /** The teams it was given to. */
  from: string[];
}

function orgRoles(org: Org): Role[] {
  const all = active(org);
  const guests = all.filter((p) => p.kind === "guest");
  return [
    {
      id: "admin",
      name: "Admin",
      can: ["Manage members, teams and apps", "Open every app with full access"],
      not: ["Close the Organization, which is done in the Forgeron Cloud console"],
      holders: all.filter(isAdmin),
      from: [],
    },
    {
      id: "member",
      name: "Member",
      can: ["Open the apps given to everyone and to their teams", "Ask for an app"],
      not: ["Open Administration, except the Marketplace"],
      holders: all.filter((p) => !isAdmin(p) && p.kind === "member"),
      from: [],
    },
    ...(guests.length
      ? [
          {
            id: "guest",
            name: "Guest",
            can: ["Open the apps given to everyone and to their teams"],
            not: ["Open Administration, except the Marketplace"],
            holders: guests,
            from: [],
          },
        ]
      : []),
  ];
}

function appRoles(org: Org, app: AppView): Role[] {
  const role = (id: string, value: string, name: string, levels: string[]): Role => ({
    id,
    name,
    can: levels.map(levelWords),
    not: app.levels.filter((l) => !levels.includes(l)).map(levelWords),
    holders: active(org).filter((p) => valueOf(ways(p, app)[0]?.grant ?? null) === value),
    from: app.access.filter((line) => valueOf(line.grant) === value).map((line) => line.subject),
  });
  return [
    ...rolesOf(app).map((r) => role(r.name, `role:${r.name}`, r.label, r.levels)),
    role("all", "all", "Full access", app.levels),
  ];
}

function Roles() {
  const { org } = useHere();
  return (
    <Page {...views("team")} title="Roles" layout="list">
      <Matrix org={org} />
    </Page>
  );
}
const views = (value: "team" | "app") => ({
  views: {
    value,
    onChange: (v: "team" | "app") => navigate(v === "app" ? "/roles/apps" : "/roles"),
    options: [
      { value: "team" as const, label: "By team" },
      { value: "app" as const, label: "By app" },
    ],
  },
});

function Matrix({ org }: { org: Org }) {
  const setAccess = useSetAccess();
  const apps = givenApps(org);
  const rows = [
    { id: EVERYONE, name: "Everyone", count: active(org).length },
    ...org.teams.map((t) => ({
      id: `team:${t.id}`,
      name: t.name,
      count: inTeam(org, t.id).length,
    })),
  ];
  return (
    <div className="ad-matrix">
      <table>
        <thead>
          <tr>
            <th scope="col">Team</th>
            {apps.map((app) => (
              <th scope="col" key={app.id}>
                <Link to={`/apps/${app.id}`}>
                  <span className="ad-name">
                    <Mark app={app} size={18} />
                    <b>{app.name}</b>
                  </span>
                </Link>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                {row.id === EVERYONE ? (
                  <b>{row.name}</b>
                ) : (
                  <Link to={`/teams/${row.id.slice(5)}`}>{row.name}</Link>
                )}
                <small>{row.count}</small>
              </th>
              {apps.map((app) => {
                const grant = grantOf(app, row.id);
                const everyone = grantOf(app, EVERYONE);
                return (
                  <td key={app.id}>
                    {row.id === `team:${ADMIN_TEAM}` && grant?.kind === "all" ? (
                      <span className="ad-full">Full access</span>
                    ) : (
                      <RolePick
                        app={app}
                        label={`${row.name} in ${app.name}`}
                        grant={grant}
                        none={row.id !== EVERYONE && everyone ? roleName(app, everyone) : "None"}
                        onChange={(next) => setAccess(app, row.id, next)}
                      />
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="ad-note">
        In grey, what everyone already has. Someone in several teams can do all that each of them
        gives.
      </p>
    </div>
  );
}

function RolesByApp() {
  const { org } = useHere();
  const { app: openApp, role: openRole } = useParams<{ app?: string; role?: string }>();
  const groups = [
    { id: ORG, name: "In the Organization", app: null, roles: orgRoles(org) },
    ...givenApps(org).map((app) => ({
      id: app.id,
      name: app.name,
      app,
      roles: appRoles(org, app),
    })),
  ];
  const group = groups.find((g) => g.id === openApp);
  const open = group?.roles.find((r) => r.id === openRole);
  const close = () => navigate("/roles/apps");
  return (
    <Page
      {...views("app")}
      title="Roles"
      layout="list"
      panel={group && open ? <RolePanel group={group} role={open} onClose={close} /> : null}
    >
      <div className="ad-roles">
        {groups.map((g) => (
          <section key={g.id}>
            <h2>
              {g.app ? <Mark app={g.app} size={18} /> : null}
              {g.name}
            </h2>
            {g.roles.map((r) => {
              const on = g === group && r === open;
              return (
                <button
                  type="button"
                  key={r.id}
                  className="ad-role"
                  aria-pressed={on}
                  onClick={() => (on ? close() : navigate(`/roles/apps/${g.id}/${r.id}`))}
                >
                  <b>{r.name}</b>
                  <span>{r.can.join(". ")}</span>
                  <em>{people(r.holders.length)}</em>
                </button>
              );
            })}
          </section>
        ))}
      </div>
    </Page>
  );
}

const SHOWN = 12;
function RolePanel({
  group,
  role,
  onClose,
}: {
  group: { name: string; app: AppView | null };
  role: Role;
  onClose: () => void;
}) {
  const { org } = useHere();
  const more = role.holders.length - SHOWN;
  return (
    <Panel
      onClose={onClose}
      title={
        <span className="ad-name">
          {group.app ? <Mark app={group.app} size={24} /> : null}
          <span className="ad-two">
            <b>{role.name}</b>
            <small>{group.name}</small>
          </span>
        </span>
      }
    >
      <Part title="Can">
        <ul className="ad-can">
          {role.can.map((c) => (
            <li key={c}>
              <Icon icon={Tick01Icon} size={12} variant="mono" />
              {c}
            </li>
          ))}
        </ul>
      </Part>
      {role.not.length ? (
        <Part title="Can't">
          <ul className="ad-can ad-cant">
            {role.not.map((c) => (
              <li key={c}>
                <Icon icon={Cancel01Icon} size={12} variant="mono" />
                {c}
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {role.from.length ? (
        <Part title="Given to">
          {role.from.map((subject) => (
            <Fact key={subject} k={subjectName(org, subject)}>
              {people(
                subject === EVERYONE ? active(org).length : inTeam(org, subject.slice(5)).length,
              )}
            </Fact>
          ))}
        </Part>
      ) : null}
      <Part
        title={
          role.holders.length
            ? `${people(role.holders.length)} ${role.holders.length === 1 ? "has" : "have"} it`
            : "Nobody has it yet"
        }
      >
        {role.holders.slice(0, SHOWN).map((p) => (
          <button
            type="button"
            key={p.id}
            className="ad-line"
            onClick={() => navigate(`/members/${p.id}`)}
          >
            <Avatar name={personName(p)} size={20} />
            <span>
              <b>{personName(p)}</b>
            </span>
          </button>
        ))}
        {more > 0 ? <p className="ad-q">and {more} more</p> : null}
      </Part>
    </Panel>
  );
}

const ByApp = () => (
  <Administration title="Roles">
    <RolesByApp />
  </Administration>
);

export const rolesPage = page(
  { name: "roles", path: "/roles", title: "Roles", access: "read" },
  () => (
    <Administration title="Roles">
      <Roles />
    </Administration>
  ),
);
export const rolesByAppPage = page(
  { name: "roles.byApp", path: "/roles/apps", title: "Roles", access: "read" },
  ByApp,
);
export const rolePage = page(
  { name: "roles.one", path: "/roles/apps/:app/:role", title: "Roles", access: "read" },
  ByApp,
);
