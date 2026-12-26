// The settings of a team: who is in it, how it works, its statuses, its labels, its deadlines.
// Its lead and the admins change them; the others read them.
import { PlusIcon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { StatusGlyph } from "@stackforge/ui/glyphs";
import { Icon } from "@stackforge/ui/icon";
import { OptionPicker, PersonPicker } from "@stackforge/ui/pickers";
import { page } from "@stackforge/sdk";
import { Link, navigate, useAction, useLauncher } from "@stackforge/sdk/pages";
import { useContext, useState } from "react";
import { CatalogContext, type TeamInfo } from "../../../../shared/ui/catalog.ts";
import { pickable } from "../../../../shared/ui/fields.tsx";
import { glyphOf } from "../../../../shared/ui/model.ts";
import { NewTeam } from "../../../../shared/ui/new-team.tsx";
import { BarButton } from "../../../../shared/ui/patterns.tsx";
import { PeopleContext } from "../../../../shared/ui/people.tsx";
import { Frame } from "../../../../shared/ui/shell.tsx";
import { forTeam } from "../../../../shared/ui/team-page.tsx";
import {
  DAYS,
  Delays,
  Line,
  Members,
  Naming,
  Saved,
  swatch,
  Toggle,
  type Change,
  type Named,
} from "../../../../shared/ui/team-parts.tsx";
import { useTools } from "../../../../shared/ui/use-tools.ts";
import type { scheduleCycles } from "../../../planning/index.ts";
import type { joinTeam, leaveTeam, updateTeam } from "../../../teams/index.ts";

function Settings({ team }: { team: TeamInfo }) {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const me = useLauncher()?.person.id ?? "";
  const tools = useTools();
  const update = useAction<typeof updateTeam>("teams.update").run;
  const schedule = useAction<typeof scheduleCycles>("planning.scheduleCycles").run;
  const join = useAction<typeof joinTeam>("teams.join").run;
  const leave = useAction<typeof leaveTeam>("teams.leave").run;
  const [naming, setNaming] = useState<Named | null>(null);
  const [founding, setFounding] = useState(false);
  const locked = !(catalog.admin || team.leadId === me);
  const inside = team.memberIds.includes(me);
  const { cycles, triage } = team.settings;

  const save = async (change: Change, after?: () => Promise<unknown>): Promise<boolean> => {
    try {
      await update({ teamId: team.id, ...change });
      await after?.();
      return true;
    } catch (error) {
      tools.fail(error);
      return false;
    }
  };
  /** The cycles of the new rhythm exist at once, not at the next hour. */
  const rhythm = (change: Partial<TeamInfo["settings"]["cycles"]>) =>
    save({ settings: { cycles: change } }, () => schedule({ teamId: team.id }));
  const add = (what: Named["what"], label: string) =>
    locked && what === "status" ? null : (
      <span className="fg-ap-end">
        <Button size="sm" variant="ghost" onClick={() => setNaming({ what })}>
          <Icon icon={PlusIcon} size={12} variant="mono" />
          {label}
        </Button>
      </span>
    );
  const labels = catalog.labels.filter((l) => l.teamId === team.id);

  return (
    <Frame
      start={{ teamId: team.id }}
      people={[...team.memberIds, team.leadId]}
      title={
        <>
          <Link to={`/teams/${team.key}`}>{team.name}</Link>
          <b>Settings</b>
        </>
      }
      actions={
        <>
          {catalog.admin ? (
            <BarButton icon={PlusIcon} label="New team" onClick={() => setFounding(true)} />
          ) : null}
        </>
      }
    >
      <div className="fg-ap-scroll">
        <div className="fg-ap-col">
          <section>
            {locked ? (
              <p className="fg-ap-lead">
                {team.leadId ? `${people.name(team.leadId)}, its lead,` : "An admin of Tasks"} can
                change these settings.
              </p>
            ) : null}
            <Line name="Name">
              {locked ? (
                team.name
              ) : (
                <Saved
                  className="tk-name"
                  label="Name"
                  max={60}
                  value={team.name}
                  onSave={(name) => save({ name })}
                />
              )}
            </Line>
            <Line name="Key" hint={`Issues are numbered ${team.key}-1, ${team.key}-2.`}>
              {locked ? (
                <code>{team.key}</code>
              ) : (
                <Saved
                  className="tk-key"
                  label="Key"
                  max={5}
                  value={team.key}
                  clean={(text) => text.toUpperCase().replace(/[^A-Z0-9]/g, "")}
                  onSave={async (key) => {
                    const done = await save({ key });
                    if (done) navigate(`/teams/${key}/settings`, { replace: true });
                    return done;
                  }}
                />
              )}
            </Line>
            <Line
              name="Members"
              hint={
                team.memberIds.length === 0
                  ? "Nobody yet."
                  : `${team.memberIds
                      .slice(0, 3)
                      .map((id) => people.name(id))
                      .join(
                        ", ",
                      )}${team.memberIds.length > 3 ? ` and ${team.memberIds.length - 3} more` : ""}.`
              }
            >
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const [go, back] = inside ? [leave, join] : [join, leave];
                  go({ teamId: team.id }).then(
                    () =>
                      tools.say(
                        inside ? `You left ${team.name}` : `You joined ${team.name}`,
                        () => {
                          back({ teamId: team.id }).catch(tools.fail);
                        },
                      ),
                    tools.fail,
                  );
                }}
              >
                {inside ? "Leave" : "Join"}
              </Button>
              {locked ? null : <Members team={team} />}
            </Line>
            <Line name="Lead" hint="Changes these settings.">
              {locked ? (
                people.name(team.leadId)
              ) : (
                <PersonPicker
                  people={pickable(people)}
                  {...(me ? { me } : {})}
                  noneLabel="Nobody"
                  value={team.leadId}
                  onChange={(leadId) => void save({ leadId })}
                />
              )}
            </Line>
          </section>
          <section>
            <h2 className="fg-ap-sec-h">How the team works</h2>
            <Line name="Triage" hint="What comes from Helpdesk or another team waits for a yes.">
              <Toggle
                label="Triage"
                on={triage.enabled}
                disabled={locked}
                onChange={(enabled) => save({ settings: { triage: { enabled } } })}
              />
            </Line>
            <Line
              name="Cycles"
              hint={
                cycles.enabled
                  ? `From ${DAYS[cycles.startDay - 1]}. What is not done moves to the next one.`
                  : "Work in short periods with a planned list."
              }
            >
              {!cycles.enabled ? null : locked ? (
                <span>{cycles.weeks === 1 ? "1 week" : `${cycles.weeks} weeks`}</span>
              ) : (
                <OptionPicker
                  label="Length of a cycle"
                  value={cycles.weeks}
                  onChange={(weeks) => void rhythm({ weeks })}
                  options={[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
                    value: n,
                    label: n === 1 ? "1 week" : `${n} weeks`,
                  }))}
                />
              )}
              <Toggle
                label="Cycles"
                on={cycles.enabled}
                disabled={locked}
                onChange={(enabled) => rhythm({ enabled })}
              />
            </Line>
          </section>
          <section>
            <h2 className="fg-ap-sec-h">Statuses{add("status", "New status")}</h2>
            <div className="tk-stat">
              {catalog.statuses
                .filter((s) => s.teamId === team.id && !["triage", "duplicate"].includes(s.family))
                .map((s) => (
                  <Button
                    key={s.id}
                    size="sm"
                    variant="ghost"
                    disabled={locked}
                    onClick={() => setNaming({ what: "status", item: s })}
                  >
                    <StatusGlyph status={glyphOf(s.family, s.name)} size={12} />
                    {s.name}
                  </Button>
                ))}
            </div>
          </section>
          <section>
            <h2 className="fg-ap-sec-h">Labels{add("label", "New label")}</h2>
            <div className="tk-stat">
              {labels.length === 0 ? (
                <span className="fg-ap-none">None of its own yet.</span>
              ) : (
                labels.map((l) => (
                  <Button
                    key={l.id}
                    size="sm"
                    variant="ghost"
                    onClick={() => setNaming({ what: "label", item: l })}
                  >
                    {swatch(l.color)}
                    {l.name}
                  </Button>
                ))
              )}
            </div>
          </section>
          <Delays team={team} disabled={locked} save={save} />
        </div>
      </div>
      {naming ? <Naming team={team} named={naming} onClose={() => setNaming(null)} /> : null}
      {founding ? <NewTeam onClose={() => setFounding(false)} /> : null}
    </Frame>
  );
}

export const teamSettingsPage = page(
  { name: "teamSettings", path: "/teams/:team/settings", title: "Team settings", access: "read" },
  forTeam(Settings),
);
