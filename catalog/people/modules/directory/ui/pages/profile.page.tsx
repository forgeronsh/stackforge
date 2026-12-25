// The profile of a person: about, job, time off, documents, with what is known of them aside.
import { ArrowRight01Icon, MoreHorizontalIcon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { Link, navigate, useLocation, useParams } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { Tabs } from "@stackforge/ui/tabs";
import { useState } from "react";

import { Face, Group, Ico, Row, Status } from "../../../../shared/ui/parts.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useApp, type Entry } from "../../../../shared/ui/store.tsx";
import { long, role } from "../../../../shared/ui/words.ts";
import { PersonFacts } from "../person-facts.tsx";
import { ProfileDialog } from "../profile-dialog.tsx";
import { JobTab } from "../job-tab.tsx";
import { PapersTab } from "../../../../shared/ui/papers-tab.tsx";
import { TimeOffTab } from "../../../../shared/ui/time-off-tab.tsx";

function Profile() {
  const { id } = useParams();
  const of = useApp().people.get(id!);
  if (of) return <Sheet key={of.id} of={of} />;
  return (
    <Page title={<Link to="/people">Directory</Link>}>
      <EmptyView
        scene="lost"
        title="Nobody here"
        text="This person left the directory, or the link is wrong."
        action={<Button onClick={() => navigate("/people")}>Back to the directory</Button>}
      />
    </Page>
  );
}

function Sheet({ of }: { of: Entry }) {
  const app = useApp();
  const { search } = useLocation();
  const [editing, setEditing] = useState(false);
  const self = of.id === app.me?.id;
  const journey = app.journeys.find((j) => j.personId === of.id);
  const tabs = [
    { id: "about", label: "About" },
    ...(app.close(of.id) ? [{ id: "job", label: "Job" }] : []),
    ...(app.close(of.id) && of.startOn <= app.today ? [{ id: "timeoff", label: "Time off" }] : []),
    ...(self || app.hr ? [{ id: "files", label: "Documents" }] : []),
  ];
  const tab = tabs.find((t) => t.id === search.get("tab"))?.id ?? "about";
  const edit = (
    <Button size="sm" onClick={() => setEditing(true)}>
      Edit
    </Button>
  );
  return (
    <Page
      title={
        <>
          <Link to="/people">Directory</Link>
          <b>{of.name}</b>
        </>
      }
      className="pp-scrollpage"
      actions={
        app.hr ? (
          <>
            <ActionMenu
              align="end"
              trigger={<IconButton icon={MoreHorizontalIcon} label="More" size="sm" />}
              items={[
                { id: "profile", label: "Edit the profile" },
                { separator: true },
                { id: "leave", label: "Prepare the departure", danger: true },
              ]}
              onSelect={(item) =>
                item === "profile"
                  ? setEditing(true)
                  : navigate(`/arrivals?new=departure&who=${of.id}`)
              }
            />
            <Button size="sm" onClick={() => app.change({ personId: of.id })}>
              Change
            </Button>
          </>
        ) : self ? (
          edit
        ) : undefined
      }
    >
      <div className="pp-id">
        <Avatar name={of.name} size={56} />
        <div>
          <h1>{of.name}</h1>
          <p className="fg-muted">{role(of.title, app.team(of.teamId))}</p>
        </div>
        <Status of={of} />
      </div>
      {journey && (app.hr || app.above(of.id)) ? (
        <Row
          className="pp-tint"
          lead={<Ico icon={ArrowRight01Icon} />}
          title={`${journey.kind === "arrival" ? "Arrives" : "Leaves"} ${long(journey.on)}`}
          note="Open the checklist"
          to={`/arrivals?see=${journey.id}`}
        />
      ) : null}
      <Tabs
        label="Profile"
        tabs={tabs}
        value={tab}
        onChange={(next) => navigate(`/people/${of.id}?tab=${next}`, { replace: true })}
      >
        <div className="pp-cols pp-tabbody" data-tab={tab}>
          <div>
            {tab === "job" ? (
              <JobTab of={of} />
            ) : tab === "timeoff" ? (
              <TimeOffTab of={of} />
            ) : tab === "files" ? (
              <PapersTab of={of} />
            ) : (
              <About of={of} onEdit={self ? () => setEditing(true) : undefined} />
            )}
          </div>
          <aside>
            <PersonFacts of={of} />
          </aside>
        </div>
      </Tabs>
      {editing ? <ProfileDialog of={of} onClose={() => setEditing(false)} /> : null}
    </Page>
  );
}

function About({ of, onEdit }: { of: Entry; onEdit: (() => void) | undefined }) {
  const app = useApp();
  const team = app.reports(of.id);
  const peers = of.managerId
    ? app.reports(of.managerId).filter((p) => p.id !== of.id && p.teamId === of.teamId)
    : [];
  const words = [...of.skills, ...of.clubs];
  const rows = (people: Entry[]) =>
    people.map((person) => (
      <Row
        key={person.id}
        lead={<Face id={person.id} size={24} />}
        title={person.name}
        note={person.title}
        to={`/people/${person.id}`}
        end={<Status of={person} />}
      />
    ));
  return (
    <>
      {of.about ? <p className="pp-lede">{of.about}</p> : null}
      {words.length > 0 ? (
        <Group title="Ask about">
          <p className="pp-tags">
            {words.map((word) => (
              <Badge key={word} variant="outline">
                {word}
              </Badge>
            ))}
          </p>
        </Group>
      ) : null}
      {onEdit && !of.about && words.length === 0 ? (
        <Group title="Ask about">
          <p className="pp-quiet">
            Say what you do and what people can ask you.{" "}
            <Button size="sm" variant="ghost" onClick={onEdit}>
              Write it
            </Button>
          </p>
        </Group>
      ) : null}
      {team.length > 0 ? (
        <Group title="Team" count={team.length}>
          {rows(team)}
        </Group>
      ) : peers.length > 0 ? (
        <Group title="Works with">{rows(peers)}</Group>
      ) : null}
    </>
  );
}

export const profilePage = page(
  { name: "profile", path: "/people/:id", title: "Profile", access: "read" },
  inPeople(Profile),
);
