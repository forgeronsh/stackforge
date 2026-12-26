// A person beside the list: their role and teams changed in place, the apps they open and why,
// what they did last; or an invitation that waits.
import { Add01Icon } from "@forgeron/icons";
import { navigate, useAction, useQuery } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useState } from "react";

import { sentence } from "../../../shared/ui/audit-words.ts";
import {
  ADMIN_TEAM,
  appsOf,
  because,
  dayOf,
  firstName,
  isAdmin,
  momentOf,
  nameOf,
  namesOf,
  personName,
  plural,
  roleName,
  subjectName,
  ways,
  type InvitationView,
  type Opener,
  type PersonView,
} from "../../../shared/ui/org.ts";
import { Fact, Mark, Panel, Part, Person, Still, useNow } from "../../../shared/ui/parts.tsx";
import { useChange, useHere } from "../../../shared/ui/shell.tsx";
import type { searchAudit } from "../../audit/index.ts";
import type { cancelInvitation, renewInvitation } from "../actions/change-invitation.action.ts";
import type { setMemberDisabled } from "../actions/set-member-disabled.action.ts";
import type { setTeamMember } from "../actions/set-team-member.action.ts";
import type { signOut } from "../actions/sign-out.action.ts";
import { GiveAccess } from "../../../shared/ui/give-access.tsx";
import { ROLES } from "../../../shared/ui/invite.tsx";

const Opens = ({ person }: { person: Opener }) => {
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
  const endSessions = useAction<typeof signOut>("people.signOut");
  const [giving, setGiving] = useState(false);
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
        {person.last_seen_at === undefined ? null : (
          <Fact k="Last here">
            {person.last_seen_at ? dayOf(person.last_seen_at) : "Never signed in"}
          </Fact>
        )}
      </Part>
      {person.disabled ? null : (
        <Part
          title="Can open"
          end={
            <Button size="sm" variant="ghost" onClick={() => setGiving(true)}>
              Give an app
            </Button>
          }
        >
          <Opens person={person} />
          {appsOf(org, person).length ? null : (
            <p className="ad-q">No app yet. Add {first} to a team, or give them one.</p>
          )}
        </Part>
      )}
      {person.disabled || person.passkeys === undefined ? null : (
        <Part
          title="Signing in"
          end={
            self || !person.last_seen_at ? null : (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void change(
                    () => endSessions.run({ person: person.id }),
                    `${first} is signed out on every device`,
                  )
                }
              >
                Sign out everywhere
              </Button>
            )
          }
        >
          <Fact k="Passkeys">
            {person.passkeys ? (
              plural(person.passkeys, "passkey")
            ) : person.linked ? (
              "None"
            ) : (
              <Badge variant="plain" dot tone="warning">
                None, signs in with a code
              </Badge>
            )}
          </Fact>
          <Fact k="Forgeron account">{person.linked ? "Linked" : "Not linked"}</Fact>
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
      {giving ? <GiveAccess person={person} onClose={() => setGiving(false)} /> : null}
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
  const change = useChange();
  const renew = useAction<typeof renewInvitation>("people.renewInvitation");
  const cancel = useAction<typeof cancelInvitation>("people.cancelInvitation");
  const input = { invitation: invitation.id };
  return (
    <Panel
      {...around}
      id={invitation.id}
      title={<Person person={{ name: null, email: invitation.email }} />}
      foot={
        <>
          <Button
            onClick={() =>
              // The new link is a new invitation: its panel takes the place of this one.
              void change(
                async () => around.to((await renew.run(input)).invitation),
                `Invitation sent again to ${invitation.email}`,
              )
            }
          >
            Send again
          </Button>
          <Button
            variant="ghost"
            className="ad-red"
            onClick={() =>
              void change(() => cancel.run(input), "Invitation cancelled").then(
                (done) => done && around.onClose(),
              )
            }
          >
            Cancel invitation
          </Button>
        </>
      }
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
