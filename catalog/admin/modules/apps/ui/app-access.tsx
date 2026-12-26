// Who opens an app: everyone, the teams, and people for themselves, each with its role.
import { Cancel01Icon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { IconButton } from "@stackforge/ui/identity";

import { useSetAccess } from "../../../shared/ui/access.ts";
import {
  ADMIN_TEAM,
  EVERYONE,
  aboutOf,
  dayIn,
  grantOf,
  isSystem,
  people,
  peopleOf,
  standsFor,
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
  const rank = (subject: string) =>
    subject === EVERYONE ? 0 : subject.startsWith("person:") ? 2 : subject === admins ? 3 : 1;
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
        {lines.map(({ subject, grant, until }) => {
          const name = subjectName(org, subject);
          const person = subject.startsWith("person:");
          return (
            <Row
              key={subject}
              {...(person ? { mark: <Avatar name={name} size={24} /> } : {})}
              title={name}
              text={
                until
                  ? `Until ${dayIn(until)}, then removed by itself`
                  : person
                    ? "Given to them"
                    : subject === EVERYONE
                      ? "Every person of the Organization"
                      : people(standsFor(org, subject).length)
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
