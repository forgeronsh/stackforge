// One team: the role it has in each app, and who is in it.
import {
  Add01Icon,
  Cancel01Icon,
  Delete02Icon,
  Edit02Icon,
  MoreHorizontalIcon,
} from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useAction, useParams } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { useState } from "react";

import {
  ADMIN_TEAM,
  BUILT_IN,
  EVERYONE,
  aboutOf,
  active,
  givenApps,
  grantOf,
  inTeam,
  nameOf,
  people,
  personName,
  roleName,
} from "../../../../shared/ui/org.ts";
import { Block, Confirm, Mark, RolePick, Row } from "../../../../shared/ui/parts.tsx";
import { Empty } from "../../../../shared/ui/patterns.tsx";
import { Administration, Page, useChange, useHere } from "../../../../shared/ui/shell.tsx";
import { useSetAccess } from "../../../../shared/ui/access.ts";
import type { deleteTeam } from "../../actions/delete-team.action.ts";
import type { setTeamMember } from "../../actions/set-team-member.action.ts";
import { TeamName } from "../team-name.tsx";

function Team() {
  const { org, me } = useHere();
  const { id = "" } = useParams<{ id?: string }>();
  const change = useChange();
  const setAccess = useSetAccess();
  const setTeam = useAction<typeof setTeamMember>("people.setTeamMember");
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useAction<typeof deleteTeam>("people.deleteTeam");
  const team = org.teams.find((t) => t.id === id);
  const up = { label: "Teams", to: "/teams" };
  if (!team)
    return (
      <Page title="Not found" up={up} layout="list">
        <Empty
          scene="lost"
          title="No such team"
          text="It may have another address now."
          action={<Button onClick={() => navigate("/teams")}>See the teams</Button>}
        />
      </Page>
    );
  const members = inTeam(org, id);
  const others = active(org).filter((p) => !p.teams.includes(id));
  const admins = id === ADMIN_TEAM;
  const put = (person: string, member: boolean) => () => setTeam.run({ team: id, person, member });
  return (
    <Page
      title={team.name}
      up={up}
      tools={
        BUILT_IN.has(id) ? null : (
          <ActionMenu
            trigger={<IconButton icon={MoreHorizontalIcon} label="More" />}
            label="More"
            align="end"
            items={[
              { id: "rename", label: "Rename", icon: Edit02Icon },
              { id: "delete", label: "Delete team", icon: Delete02Icon, danger: true },
            ]}
            onSelect={(what) => (what === "delete" ? setDeleting(true) : setRenaming(true))}
          />
        )
      }
    >
      <Block
        title="Apps"
        about={
          admins
            ? "Admins open every app, and manage the Organization."
            : "What every member of the team can open."
        }
      >
        {givenApps(org).map((app) => {
          const grant = grantOf(app, `team:${id}`);
          const everyone = grantOf(app, EVERYONE);
          return (
            <Row
              key={app.id}
              mark={<Mark app={app} size={24} />}
              title={app.name}
              text={aboutOf(org, app)}
              end={
                admins && grant?.kind === "all" ? (
                  <span className="ad-q">Full access</span>
                ) : (
                  <RolePick
                    app={app}
                    label={`${team.name} in ${app.name}`}
                    grant={grant}
                    none={everyone ? `${roleName(app, everyone)}, like everyone` : "No access"}
                    onChange={(next) => setAccess(app, `team:${id}`, next)}
                  />
                )
              }
            />
          );
        })}
      </Block>
      <Block
        title="Members"
        end={
          <ActionMenu
            trigger={
              <Button size="sm" disabled={others.length === 0}>
                <Icon icon={Add01Icon} size={12} variant="mono" />
                Add
              </Button>
            }
            label="Add a member"
            align="end"
            items={others.map((p) => ({
              id: p.id,
              label: personName(p),
              glyph: <Avatar name={personName(p)} size={16} />,
            }))}
            onSelect={(person) =>
              void change(
                put(person, true),
                `${nameOf(org, person)} joined ${team.name}`,
                put(person, false),
              )
            }
          />
        }
      >
        {members.map((p) => (
          <Row
            key={p.id}
            mark={<Avatar name={personName(p)} size={24} />}
            title={personName(p)}
            text={p.name ? p.email : null}
            onClick={() => navigate(`/members/${p.id}`)}
            end={
              admins && p.id === me ? null : (
                <IconButton
                  icon={Cancel01Icon}
                  size="sm"
                  label={`Remove ${personName(p)}`}
                  onClick={() =>
                    void change(
                      put(p.id, false),
                      `${personName(p)} left ${team.name}`,
                      put(p.id, true),
                    )
                  }
                />
              )
            }
          />
        ))}
        {members.length ? null : (
          <Empty
            scene="tray"
            title="Nobody in this team yet"
            text="Add the first member, they get the apps above at once."
          />
        )}
      </Block>
      {deleting ? (
        <Confirm
          title={`Delete ${team.name}?`}
          text={
            members.length
              ? `${people(members.length)} ${members.length === 1 ? "loses" : "lose"} the apps they open through this team. Their accounts stay.`
              : "Nobody is in it. This can't be undone."
          }
          action="Delete team"
          onClose={() => setDeleting(false)}
          onDone={() => {
            setDeleting(false);
            void change(() => remove.run({ team: id }), `${team.name} is deleted`).then(
              (done) => done && navigate("/teams"),
            );
          }}
        />
      ) : null}
      {renaming ? <TeamName team={team} onClose={() => setRenaming(false)} /> : null}
    </Page>
  );
}

export const teamPage = page(
  { name: "team", path: "/teams/:id", title: "Team", access: "read" },
  () => (
    <Administration title="Team">
      <Team />
    </Administration>
  ),
);
