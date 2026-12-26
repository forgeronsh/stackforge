// Home: what waits for the person, the news, and who is away today.
import {
  ArrowRight01Icon,
  BirthdayCakeIcon,
  Calendar03Icon,
  Doc01Icon,
  UserAdd01Icon,
} from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { Link, navigate } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { type ReactNode } from "react";

import { addDays, daysBetween, holidayOn } from "../../../../shared/days.ts";
import { Face, Group, Ico, Row } from "../../../../shared/ui/parts.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useApp } from "../../../../shared/ui/store.tsx";
import {
  count,
  day,
  first,
  inDays,
  KIND,
  nextBirthday,
  span,
} from "../../../../shared/ui/words.ts";
import { NewsGroup } from "../news-group.tsx";
import { NoFile } from "../../../../shared/ui/no-file.tsx";

const SOON = 30;

function Home() {
  const app = useApp();
  if (app.me === null) return <NoFile />;
  const { me, today } = app;
  const next = (app.mine?.leaves ?? [])
    .filter((l) => l.state === "approved" && l.from >= today)
    .sort((a, b) => a.from.localeCompare(b.from))[0];
  const left = app.mine?.left;
  return (
    <Page
      title="Home"
      className="pp-scrollpage"
      actions={
        <>
          <Button variant="ghost" size="sm" onClick={() => navigate(`/people/${me.id}`)}>
            My profile
          </Button>
          <Button variant="primary" size="sm" onClick={() => app.ask({ from: null, to: null })}>
            Ask for time off
          </Button>
        </>
      }
    >
      <div className="pp-hello">
        <h1>Hello {first(me.name)}</h1>
        {left || next ? (
          <p>
            {left ? (
              <>
                <Link to="/time-off">
                  <b>{left.paid}</b> days of paid leave
                </Link>
                <Link to="/time-off">
                  <b>{left.rtt}</b> RTT
                </Link>
              </>
            ) : null}
            {next ? (
              <span>
                Next time off {inDays(next.from, today)}, {span(next.from, next.to, today)}
              </span>
            ) : null}
          </p>
        ) : null}
      </div>
      <div className="pp-cols">
        <div>
          <Waiting me={me.id} />
          <NewsGroup />
        </div>
        <aside>
          <Away />
          <Soon />
        </aside>
      </div>
    </Page>
  );
}

function Waiting({ me }: { me: string }) {
  const app = useApp();
  const steps = app.journeys
    .flatMap((journey) =>
      journey.steps
        .filter((s) => !s.done && (s.ownerId === me || (app.hr && s.ownerId === null)))
        .map((step) => ({ step, journey })),
    )
    .sort((a, b) => a.step.due.localeCompare(b.step.due))
    .slice(0, 4);
  const unread = (app.documents?.documents ?? []).filter((d) => d.must && !d.read);
  const arrow = <Ico icon={ArrowRight01Icon} />;
  return (
    <Group title="Waiting for you">
      {app.waiting.length + steps.length + unread.length === 0 ? (
        <p className="pp-quiet">Nothing. Enjoy your day.</p>
      ) : null}
      {app.waiting.map((l) => (
        <Row
          key={l.id}
          lead={<Face id={l.personId} />}
          title={`${l.name} asks for ${count(l.days, "day")}`}
          note={`${KIND[l.kind ?? "paid"]}, ${span(l.from, l.to, app.today)}`}
          to={`/time-off?view=calendar&see=${l.id}`}
          end={arrow}
        />
      ))}
      {steps.map(({ step, journey }) => (
        <Row
          key={step.id}
          lead={<Ico icon={UserAdd01Icon} />}
          title={step.title}
          note={`${app.people.get(journey.personId)?.name ?? ""}, ${journey.kind}`}
          to={`/arrivals?see=${journey.id}`}
          end={
            <span className={step.due < app.today ? "pp-late" : ""}>
              {day(step.due, app.today)}
            </span>
          }
        />
      ))}
      {unread.map((d) => (
        <Row
          key={d.id}
          lead={<Ico icon={Doc01Icon} />}
          title={`Read “${d.name}”`}
          to={`/documents?see=${d.id}`}
          end={arrow}
        />
      ))}
    </Group>
  );
}

function Away() {
  const app = useApp();
  const away = app.away.filter((l) => l.kind !== "home" && app.people.has(l.personId));
  return (
    <Group
      title={away.length > 0 ? `Away today, ${away.length}` : "Away today"}
      end={<Link to="/time-off?view=calendar">Calendar</Link>}
    >
      {away.length === 0 ? <p className="pp-quiet">Nobody.</p> : null}
      {away.map((l) => (
        <Row
          key={l.id}
          lead={<Face id={l.personId} />}
          title={app.people.get(l.personId)!.name}
          to={`/people?see=${l.personId}`}
          end={<span>until {day(l.to, app.today)}</span>}
        />
      ))}
    </Group>
  );
}

function Soon() {
  const app = useApp();
  const { today } = app;
  const region = app.mine?.rules.region;
  const list: { on: string; row: ReactNode }[] = [];
  const add = (on: string, key: string, icon: ReactNode, title: string, to?: string) =>
    list.push({
      on,
      row: <Row key={key} lead={icon} title={title} end={day(on, today)} {...(to ? { to } : {})} />,
    });
  for (const person of app.list) {
    const birthday = person.birthday ? nextBirthday(person.birthday, today, SOON) : undefined;
    const see = `/people?see=${person.id}`;
    if (birthday)
      add(
        birthday,
        `b${person.id}`,
        <Ico icon={BirthdayCakeIcon} />,
        `${first(person.name)}'s birthday`,
        see,
      );
    if (person.startOn > today && person.startOn <= addDays(today, SOON))
      add(
        person.startOn,
        `s${person.id}`,
        <Ico icon={UserAdd01Icon} />,
        `${person.name} starts`,
        see,
      );
  }
  for (const on of daysBetween(today, addDays(today, SOON))) {
    const holiday = holidayOn(on, region);
    if (holiday) add(on, on, <Ico icon={Calendar03Icon} />, holiday);
  }
  if (list.length === 0) return null;
  return (
    <Group title="Coming up">
      {list
        .sort((a, b) => a.on.localeCompare(b.on))
        .slice(0, 5)
        .map(({ row }) => row)}
    </Group>
  );
}

export const homePage = page(
  { name: "home", path: "/", title: "Home", access: "read" },
  inPeople(Home),
);
