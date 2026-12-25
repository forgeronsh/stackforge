// Who opens an app: everyone, and the teams, each with its role.
import { Cancel01Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Combobox } from "@stackforge/ui/combobox";
import { Dialog } from "@stackforge/ui/dialog";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useState } from "react";

import { useSetAccess } from "../../../shared/ui/access.ts";
import {
  ADMIN_TEAM,
  EVERYONE,
  aboutOf,
  active,
  grantFrom,
  grantOf,
  inTeam,
  isSystem,
  levelWords,
  levelsOf,
  people,
  peopleOf,
  rolesOf,
  subjectName,
  type AppView,
} from "../../../shared/ui/org.ts";
import { Block, RolePick, Row } from "../../../shared/ui/parts.tsx";
import { Empty } from "../../../shared/ui/patterns.tsx";
import { useHere } from "../../../shared/ui/shell.tsx";

export function Access({ app }: { app: AppView }) {
  const { org } = useHere();
  const setAccess = useSetAccess();
  if (isSystem(app))
    return (
      <p className="ap-lead">
        Part of every Organization: everyone has {app.name}, and sees in it what is theirs.
      </p>
    );
  const admins = `team:${ADMIN_TEAM}`;
  const rank = (subject: string) => (subject === EVERYONE ? 0 : subject === admins ? 2 : 1);
  const lines = app.access
    .filter((line) => grantOf(app, line.subject))
    .toSorted(
      (a, b) =>
        rank(a.subject) - rank(b.subject) ||
        subjectName(org, a.subject).localeCompare(subjectName(org, b.subject)),
    );
  const count = peopleOf(org, app).length;
  return (
    <>
      <p className="ap-lead">
        {aboutOf(org, app)} {people(count)} can open it.
      </p>
      <Block title="Who opens it">
        {lines.map(({ subject, grant }) => {
          const name = subjectName(org, subject);
          return (
            <Row
              key={subject}
              title={name}
              text={
                subject === EVERYONE
                  ? "Every person of the Organization"
                  : people(inTeam(org, subject.slice(5)).length)
              }
              end={
                subject === admins && grant.kind === "all" ? (
                  <span className="ad-q">Full access</span>
                ) : (
                  <>
                    <RolePick
                      app={app}
                      label={`Role of ${name}`}
                      grant={grant}
                      onChange={(next) => setAccess(app, subject, next)}
                    />
                    <IconButton
                      icon={Cancel01Icon}
                      size="sm"
                      label={`Remove ${name}`}
                      onClick={() => void setAccess(app, subject, { kind: "none" })}
                    />
                  </>
                )
              }
            />
          );
        })}
        {lines.length ? null : (
          <Empty scene="tray" title="Nobody opens it yet" text="Give access to a first team." />
        )}
      </Block>
    </>
  );
}

export function GiveAccess({ app, onClose }: { app: AppView; onClose: () => void }) {
  const { org } = useHere();
  const setAccess = useSetAccess();
  const roles = rolesOf(app);
  const [subject, setSubject] = useState<string | null>(null);
  const [role, setRole] = useState(() => {
    const first = roles.find((r) => r.default) ?? roles[0];
    return first ? `role:${first.name}` : "all";
  });
  const options = [
    { value: EVERYONE, label: "Everyone", hint: String(active(org).length) },
    ...org.teams.map((t) => ({
      value: `team:${t.id}`,
      label: t.name,
      hint: String(inTeam(org, t.id).length),
    })),
  ].filter((o) => !grantOf(app, o.value));
  const give = async () => {
    if (subject && (await setAccess(app, subject, grantFrom(role)))) onClose();
  };
  return (
    <Dialog
      title={`Give access to ${app.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!subject} onClick={() => void give()}>
            Give access
          </Button>
        </>
      }
    >
      <div className="ad-form">
        <div className="fg-field">
          <span className="fg-field-label">Team</span>
          <Combobox
            label="Team"
            placeholder="Search a team"
            emptyText="No other team"
            options={options}
            value={subject}
            onChange={setSubject}
          />
        </div>
        <SelectMenu
          label="Role"
          showLabel
          value={role}
          onChange={(v) => v && setRole(v)}
          options={[
            ...roles.map((r) => ({ value: `role:${r.name}`, label: r.label })),
            { value: "all", label: "Full access" },
          ]}
        />
        <p className="ad-q">{levelsOf(app, grantFrom(role)).map(levelWords).join(". ")}.</p>
      </div>
    </Dialog>
  );
}
