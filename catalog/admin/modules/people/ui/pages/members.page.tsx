// Members: everyone in the Organization and the invitations that wait, in one list; a click opens
// the person beside it.
import { Cancel01Icon, Package01Icon, UserGroupIcon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useAction, useParams } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Checkbox } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { Table } from "@stackforge/ui/table";
import { useState } from "react";

import {
  ADMIN_TEAM,
  appsOf,
  dayIn,
  dayOf,
  givenApps,
  isAdmin,
  people as countPeople,
  personName,
  type InvitationView,
  type PersonView,
} from "../../../../shared/ui/org.ts";
import { AddButton, Mark, Person, Still } from "../../../../shared/ui/parts.tsx";
import {
  Empty,
  FilterButton,
  FilterLine,
  type FieldDef,
  type Filters,
} from "../../../../shared/ui/patterns.tsx";
import { Administration, Page, useChange, useHere } from "../../../../shared/ui/shell.tsx";
import type { setTeamMember } from "../../actions/set-team-member.action.ts";
import { Invite } from "../../../../shared/ui/invite.tsx";
import { InvitationPanel, MemberPanel } from "../member-panel.tsx";

/** A line of the list: a person, or an invitation nobody answered yet. */
interface Line {
  id: string;
  name: string | null;
  email: string;
  teams: string[];
  disabled: boolean;
  person?: PersonView;
  invitation?: InvitationView;
}
type View = "all" | "admins" | "guests" | "invited" | "off";
const IN_VIEW: Record<View, (line: Line) => boolean> = {
  all: (l) => !l.disabled,
  admins: (l) => l.person !== undefined && !l.disabled && isAdmin(l),
  guests: (l) => l.person?.kind === "guest" && !l.disabled,
  invited: (l) => l.invitation !== undefined,
  off: (l) => l.disabled,
};
const VIEWS: Array<[View, string]> = [
  ["all", "Everyone"],
  ["admins", "Admins"],
  ["guests", "Guests"],
  ["invited", "Invited"],
  ["off", "Off"],
];

function Members() {
  const { org } = useHere();
  const { id } = useParams<{ id?: string }>();
  const change = useChange();
  const setTeam = useAction<typeof setTeamMember>("people.setTeamMember");
  const [view, setView] = useState<View>("all");
  const [filters, setFilters] = useState<Filters>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);
  const teams = org.teams.filter((t) => t.id !== ADMIN_TEAM);
  const lines: Line[] = [
    ...org.people.map((person) => ({ ...person, person })),
    ...org.invitations.map((invitation) => ({
      id: invitation.id,
      name: null,
      email: invitation.email,
      teams: invitation.teams,
      disabled: false,
      invitation,
    })),
  ];
  const fields: FieldDef[] = [
    {
      id: "team",
      label: "Team",
      icon: UserGroupIcon,
      options: teams.map((t) => ({ value: t.id, label: t.name })),
    },
    {
      id: "app",
      label: "App",
      icon: Package01Icon,
      options: givenApps(org).map((a) => ({
        value: a.id,
        label: a.name,
        glyph: <Mark app={a} size={16} />,
      })),
    },
  ];
  const rows = lines.filter(
    (l) =>
      IN_VIEW[view](l) &&
      (!filters.team || filters.team.some((t) => l.teams.includes(t))) &&
      (!filters.app || appsOf(org, l).some((a) => filters.app?.includes(a.id))),
  );
  const pickable = rows.filter((l) => l.person !== undefined).map((l) => l.id);
  const every = pickable.length > 0 && pickable.every((p) => picked.includes(p));
  const count = (v: View) => lines.filter(IN_VIEW[v]).length;
  const open = lines.find((l) => l.id === id);
  const around = {
    ids: rows.map((l) => l.id),
    to: (next: string) => navigate(`/members/${next}`),
    onClose: () => navigate("/members"),
  };
  const addTo = (team: string) => {
    const fresh = org.people.filter((p) => picked.includes(p.id) && !p.teams.includes(team));
    const put = (member: boolean) => async () => {
      for (const p of fresh) await setTeam.run({ team, person: p.id, member });
    };
    const name = teams.find((t) => t.id === team)?.name ?? team;
    setPicked([]);
    void (fresh.length
      ? change(put(true), `${countPeople(fresh.length)} added to ${name}`, put(false))
      : change(async () => {}, `Already in ${name}`));
  };
  return (
    <Page
      title="Members"
      layout="list"
      views={{
        value: view,
        onChange: (v) => {
          setView(v);
          setPicked([]);
        },
        options: VIEWS.filter(([v]) => v !== "guests" || count(v) > 0).map(([value, label]) => ({
          value,
          label,
          ...((value === "all" || value === "invited") && count(value)
            ? { count: count(value) }
            : {}),
        })),
      }}
      tools={<FilterButton fields={fields} filters={filters} setFilters={setFilters} />}
      action={<AddButton onClick={() => setInviting(true)}>Invite</AddButton>}
      panel={
        open?.person ? (
          <MemberPanel key={open.id} person={open.person} {...around} />
        ) : open?.invitation ? (
          <InvitationPanel key={open.id} invitation={open.invitation} {...around} />
        ) : null
      }
    >
      <FilterLine fields={fields} filters={filters} setFilters={setFilters} />
      <Table
        label="Members"
        className={picked.length ? "ad-table ad-members ap-anysel" : "ad-table ad-members"}
        rows={rows}
        rowKey={(l) => l.id}
        onRowClick={(l) => navigate(open?.id === l.id ? "/members" : `/members/${l.id}`)}
        empty={
          <Empty
            scene="search"
            title="No one here"
            text={view === "off" ? "No account is turned off." : "Nobody matches."}
            action={
              <Button
                onClick={() => {
                  setView("all");
                  setFilters({});
                }}
              >
                Show everyone
              </Button>
            }
          />
        }
        columns={[
          {
            key: "pick",
            header: (
              <Checkbox
                label={<span className="ad-sr">Select all</span>}
                checked={every}
                indeterminate={!every && picked.length > 0}
                onChange={() => setPicked(every ? [] : pickable)}
              />
            ),
            render: (l) =>
              l.person ? (
                <Still>
                  <Checkbox
                    label={<span className="ad-sr">Select {personName(l)}</span>}
                    checked={picked.includes(l.id)}
                    onChange={() =>
                      setPicked(
                        picked.includes(l.id)
                          ? picked.filter((p) => p !== l.id)
                          : [...picked, l.id],
                      )
                    }
                  />
                </Still>
              ) : null,
          },
          { key: "name", header: "Name", render: (l) => <Person person={l} /> },
          {
            key: "role",
            header: "Role",
            render: (l) =>
              isAdmin(l) ? (
                "Admin"
              ) : (
                <span className="ad-q">{l.person?.kind === "guest" ? "Guest" : "Member"}</span>
              ),
          },
          {
            key: "teams",
            header: "Teams",
            render: (l) => (
              <span className="ad-q">
                {teams
                  .filter((t) => l.teams.includes(t.id))
                  .map((t) => t.name)
                  .join(", ") || "None"}
              </span>
            ),
          },
          {
            key: "apps",
            header: "Apps",
            render: (l) => (
              <span className="ad-stack">
                {appsOf(org, l)
                  .slice(0, 6)
                  .map((a) => (
                    <Mark key={a.id} app={a} size={18} />
                  ))}
              </span>
            ),
          },
          {
            key: "state",
            header: "Last here",
            align: "end",
            render: (l) =>
              l.invitation ? (
                <Badge variant="plain" dot tone="warning">
                  Invited, until {dayIn(l.invitation.expires_at)}
                </Badge>
              ) : l.disabled ? (
                <Badge variant="plain" dot>
                  Turned off
                </Badge>
              ) : l.person?.last_seen_at === undefined ? null : (
                <span className="ad-q">
                  {l.person.last_seen_at ? dayOf(l.person.last_seen_at) : "Never"}
                </span>
              ),
          },
        ]}
      />
      {picked.length ? (
        <div className="fg-selbar ad-bulk" role="toolbar" aria-label="Selected members">
          <b>{picked.length} selected</b>
          <ActionMenu
            trigger={<Button size="sm">Add to a team</Button>}
            label="Add to a team"
            items={teams.map((t) => ({ id: t.id, label: t.name }))}
            onSelect={addTo}
          />
          <IconButton
            icon={Cancel01Icon}
            label="Clear the selection"
            size="sm"
            onClick={() => setPicked([])}
          />
        </div>
      ) : null}
      {inviting ? <Invite onClose={() => setInviting(false)} /> : null}
    </Page>
  );
}

const MembersPage = () => (
  <Administration title="Members">
    <Members />
  </Administration>
);

export const membersPage = page(
  { name: "members", path: "/members", title: "Members", access: "read" },
  MembersPage,
);
export const memberPage = page(
  { name: "member", path: "/members/:id", title: "Members", access: "read" },
  MembersPage,
);
