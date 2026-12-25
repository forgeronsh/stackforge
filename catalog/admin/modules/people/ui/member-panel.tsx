// A person beside the list: their role and teams changed in place, the apps they open and why,
// what they did last; or an invitation that waits.
import { Add01Icon } from "@forgeron/icons";
import { navigate, useAction, useQuery } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";

import { sentence } from "../../../shared/ui/audit-words.ts";
import {
  ADMIN_TEAM,
  EVERYONE,
  appsOf,
  dayOf,
  firstName,
  isAdmin,
  momentOf,
  nameOf,
  namesOf,
  personName,
  roleName,
  subjectName,
  ways,
  type InvitationView,
  type Org,
  type PersonView,
  type Way,
} from "../../../shared/ui/org.ts";
import { Fact, Mark, Panel, Part, Person, Still, useNow } from "../../../shared/ui/parts.tsx";
import { useChange, useHere } from "../../../shared/ui/shell.tsx";
import type { searchAudit } from "../../audit/index.ts";
import type { setMemberDisabled } from "../actions/set-member-disabled.action.ts";
import type { setTeamMember } from "../actions/set-team-member.action.ts";
import { ROLES } from "../../../shared/ui/invite.tsx";

/** Why a person opens an app: "Like everyone", "From Sales", "Like everyone, and from Sales". */
function because(org: Org, list: Way[]): string {
  const teams = list
    .filter((w) => w.subject !== EVERYONE)
    .map((w) => subjectName(org, w.subject))
    .join(" and ");
  if (!list.some((w) => w.subject === EVERYONE)) return `From ${teams}`;
  return teams ? `Like everyone, and from ${teams}` : "Like everyone";
}

const Opens = ({ person }: { person: Pick<PersonView, "teams" | "disabled"> }) => {
  const { org } = useHere();
  return appsOf(org, person).map((app) => {
    const list = ways(person, app);
    return (
      <button
        type="button"
        key={app.id}
        className="ad-line"
        onClick={() => navigate(`/apps/${app.id}`)}
      >
        <Mark app={app} />
        <span>
          <b>{app.name}</b>
          <small>{because(org, list)}</small>
        </span>
        <em>{roleName(app, list[0]?.grant ?? null)}</em>
      </button>
    );
  });
};

interface Around {
  ids: string[];
  to: (id: string) => void;
  onClose: () => void;
}

export function MemberPanel({ person, ...around }: { person: PersonView } & Around) {
  const { org, me } = useHere();
  const change = useChange();
  const setTeam = useAction<typeof setTeamMember>("people.setTeamMember");
  const setOff = useAction<typeof setMemberDisabled>("people.setDisabled");
  const recent = useQuery<typeof searchAudit>("audit.search", {
    person: person.id,
    changes: true,
    limit: 4,
  });
  const [role, chooseRole] = useNow(isAdmin(person) ? "admin" : "member");
  const first = firstName(person);
  const self = person.id === me;
  const teams = org.teams.filter((t) => t.id !== ADMIN_TEAM);
  const team = (id: string, member: boolean) => () =>
    setTeam.run({ team: id, person: person.id, member });
  const off = (disabled: boolean) => () => setOff.run({ person: person.id, disabled });
  const events = recent.data?.events ?? [];
  return (
    <Panel
      {...around}
      id={person.id}
      title={<Person person={person} />}
      foot={
        self ? null : person.disabled ? (
          <Button
            onClick={() =>
              void change(off(false), `${personName(person)} can sign in again`, off(true))
            }
          >
            Turn back on
          </Button>
        ) : (
          <Button
            variant="ghost"
            className="ad-red"
            onClick={() =>
              void change(
                off(true),
                `${personName(person)} is signed out and can't come back`,
                off(false),
              )
            }
          >
            Turn off account
          </Button>
        )
      }
    >
      <Part title="In the Organization">
        {person.disabled ? (
          <Fact k="Account">
            <Badge variant="plain" dot>
              Turned off
            </Badge>
          </Fact>
        ) : null}
        <Fact k="Role">
          {person.kind === "guest" ? (
            "Guest"
          ) : (
            <Still className="ad-pick">
              <SelectMenu
                label="Role"
                size="sm"
                options={ROLES}
                value={role}
                disabled={self}
                onChange={(next) => {
                  if (!next || next === role) return;
                  const admin = next === "admin";
                  chooseRole(
                    next,
                    change(
                      team(ADMIN_TEAM, admin),
                      `${personName(person)} is now ${admin ? "an admin" : "a member"}`,
                      team(ADMIN_TEAM, !admin),
                    ),
                  );
                }}
              />
            </Still>
          )}
        </Fact>
        <Fact k="Teams">
          <span className="ad-tags">
            {teams
              .filter((t) => person.teams.includes(t.id))
              .map((t) => (
                <Badge
                  key={t.id}
                  variant="outline"
                  onRemove={() =>
                    void change(team(t.id, false), `${first} left ${t.name}`, team(t.id, true))
                  }
                  removeLabel={`Remove from ${t.name}`}
                >
                  {t.name}
                </Badge>
              ))}
            <ActionMenu
              trigger={
                <IconButton
                  icon={Add01Icon}
                  label="Add to a team"
                  size="sm"
                  disabled={teams.every((t) => person.teams.includes(t.id))}
                />
              }
              label="Add to a team"
              items={teams
                .filter((t) => !person.teams.includes(t.id))
                .map((t) => ({ id: t.id, label: t.name }))}
              onSelect={(id) => {
                const name = teams.find((t) => t.id === id)?.name ?? id;
                void change(team(id, true), `${first} joined ${name}`, team(id, false));
              }}
            />
          </span>
        </Fact>
      </Part>
      {person.disabled ? null : (
        <Part title="Can open">
          <Opens person={person} />
          {appsOf(org, person).length ? null : (
            <p className="ad-q">No app yet. Add {first} to a team to open some.</p>
          )}
        </Part>
      )}
      {events.length ? (
        <Part title="Did recently">
          {events.map((e) => {
            const said = sentence(e, namesOf(org));
            return (
              <div key={e.hash} className="ad-did">
                <span>{said.charAt(0).toUpperCase() + said.slice(1)}</span>
                <small>{momentOf(e.at)}</small>
              </div>
            );
          })}
        </Part>
      ) : null}
    </Panel>
  );
}

export function InvitationPanel({
  invitation,
  ...around
}: { invitation: InvitationView } & Around) {
  const { org } = useHere();
  const waiting = { teams: invitation.teams, disabled: false };
  const teams = invitation.teams.filter((t) => t !== ADMIN_TEAM);
  return (
    <Panel
      {...around}
      id={invitation.id}
      title={<Person person={{ name: null, email: invitation.email }} />}
    >
      <Part title="Invitation">
        <Fact k="Role">{isAdmin(waiting) ? "Admin" : "Member"}</Fact>
        <Fact k="Teams">
          {teams.map((t) => subjectName(org, `team:${t}`)).join(", ") || "None"}
        </Fact>
        {invitation.invited_by ? (
          <Fact k="Sent by">{nameOf(org, invitation.invited_by)}</Fact>
        ) : null}
        <Fact k="Expires">{dayOf(invitation.expires_at)}</Fact>
      </Part>
      <Part title="Will open">
        <Opens person={waiting} />
        {appsOf(org, waiting).length ? null : <p className="ad-q">No app yet.</p>}
      </Part>
    </Panel>
  );
}
