// Five weeks of a team or more: who is away, who asks, and how many people are left each day.
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Popover } from "@stackforge/ui/popover";
import { Input } from "@stackforge/ui/form";
import { Link } from "@stackforge/sdk/pages";
import { useRef, useState, type PointerEvent, type ReactNode } from "react";

import { addDays, daysBetween, gap, holidayOn, isOff, workedDays } from "../../../shared/days.ts";
import { awayBetween, present } from "../../../shared/ui/presence.ts";
import {
  useApp,
  useData,
  useRun,
  type CalendarLeave,
  type Entry,
} from "../../../shared/ui/store.tsx";
import { cls, count, first, KIND, month, span, weekday } from "../../../shared/ui/words.ts";
import type { decide } from "../actions/decide.action.ts";
import type { calendar } from "../queries/calendar.query.ts";

const SPAN = 35;
const share = (days: number) => `${(days / SPAN) * 100}%`;

export function TeamCalendar(props: {
  /** The first day shown. */
  start: string;
  /** The teams shown, in order; null for those who have none. */
  teams: readonly (string | null)[];
  see: string | null;
}) {
  const app = useApp();
  const { start, see, teams } = props;
  const end = addDays(start, SPAN - 1);
  const leaves = useData<typeof calendar>("timeoff.calendar", { from: start, to: end }).data
    ?.leaves;
  const region = app.mine?.rules.region;
  const days = daysBetween(start, end);
  const months = [...new Set(days.map((d) => d.slice(0, 7)))].map((key) => ({
    key,
    days: days.filter((d) => d.startsWith(key)).length,
  }));
  const shade = (d: string) => cls(isOff(d, region) && "pp-offd", d === app.today && "pp-now");
  const place = (from: string, to: string) => {
    const left = Math.max(0, gap(start, from));
    return { left: share(left), width: share(Math.min(SPAN - 1, gap(start, to)) - left + 1) };
  };
  return (
    <>
      <div className="pp-cal">
        <div className="pp-cal-in">
          <div className="pp-cal-h">
            <span />
            <div>
              <div className="pp-cal-m">
                {months.map((m) => (
                  <b key={m.key} style={{ width: share(m.days) }}>
                    {m.days > 2 ? month(m.key).split(" ")[0] : ""}
                  </b>
                ))}
              </div>
              <div className="pp-cal-d">
                {days.map((d) => (
                  <span key={d} title={holidayOn(d, region) ?? weekday(d)} className={shade(d)}>
                    {Number(d.slice(8))}
                  </span>
                ))}
              </div>
            </div>
          </div>
          {teams.map((id) => {
            const people = app.list
              .filter((p) => p.teamId === id && (p.leaveOn === null || p.leaveOn >= start))
              .sort((a, b) => Number(b.id === app.me?.id) - Number(a.id === app.me?.id));
            if (people.length === 0) return null;
            const minimum = app.teams.find((t) => t.id === id)?.minimum ?? null;
            const counts = minimum !== null && (app.hr || people.some((p) => app.above(p.id)));
            return (
              <section key={id}>
                <div className="pp-cal-r pp-cal-t">
                  <span>
                    <b>{app.team(id) || "No team yet"}</b>
                    {counts ? <small>min {minimum}</small> : null}
                  </span>
                  <div className="pp-cal-d">
                    {counts && leaves
                      ? days.map((d) => {
                          if (isOff(d, region)) return <span key={d} />;
                          const { here, of } = present(people, leaves, d);
                          return (
                            <span
                              key={d}
                              title={`${here} of ${of} there on ${weekday(d)}`}
                              className={here < minimum ? "pp-low" : ""}
                            >
                              {here}
                            </span>
                          );
                        })
                      : null}
                  </div>
                </div>
                {people.map((person) => (
                  <Line key={person.id} of={person} days={days}>
                    {days.map((d, i) => (
                      <i key={d} className={shade(d)} style={{ left: share(i), width: share(1) }} />
                    ))}
                    {(leaves ?? [])
                      .filter((l) => l.personId === person.id)
                      .map((l) => (
                        <Bar
                          key={l.id}
                          of={l}
                          who={person}
                          style={place(l.from, l.to)}
                          open={see === l.id}
                          near={leaves!}
                        />
                      ))}
                  </Line>
                ))}
              </section>
            );
          })}
        </div>
      </div>
      <p className="pp-legend">
        <span>
          <i className="pp-leave" />
          Away
        </span>
        <span>
          <i className="pp-leave pp-asked" />
          Waiting
        </span>
        <span>
          <i className="pp-leave pp-home2" />
          Remote
        </span>
        {app.me ? <span className="pp-tip">Drag on your line to ask for days</span> : null}
      </p>
    </>
  );
}

/** The line of a person. On one's own, dragging over days asks for them. */
function Line(props: { of: Entry; days: readonly string[]; children: ReactNode }) {
  const app = useApp();
  const { of, days } = props;
  const mine = of.id === app.me?.id;
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const at = (event: PointerEvent) => {
    const box = track.current!.getBoundingClientRect();
    const day = Math.floor(((event.clientX - box.left) / box.width) * days.length);
    return Math.min(days.length - 1, Math.max(0, day));
  };
  const [low, high] = drag ? [drag.from, drag.to].sort((a, b) => a - b) : [0, 0];
  const drop = () => {
    const [from, to] = [days[low!]!, days[high!]!];
    setDrag(null);
    if (from >= app.today && workedDays(from, to, app.mine?.rules.region).length > 0)
      app.ask({ from, to });
  };
  return (
    <div className="pp-cal-r">
      <Link to={`/people/${of.id}`}>
        <Avatar name={of.name} size={20} />
        <span>{mine ? "You" : of.name}</span>
      </Link>
      <div
        ref={track}
        className={cls("pp-track", mine && "pp-mine")}
        {...(mine
          ? {
              onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
                if ((event.target as Element).closest(".pp-leave")) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                setDrag({ from: at(event), to: at(event) });
              },
              onPointerMove: (event: PointerEvent) =>
                drag && setDrag({ from: drag.from, to: at(event) }),
              onPointerUp: () => drag && drop(),
              onPointerCancel: () => setDrag(null),
            }
          : {})}
      >
        {props.children}
        {drag ? (
          <span className="pp-sel" style={{ left: share(low!), width: share(high! - low! + 1) }} />
        ) : null}
      </div>
    </div>
  );
}

function Bar(props: {
  of: CalendarLeave;
  who: Entry;
  style: { left: string; width: string };
  open: boolean;
  near: readonly CalendarLeave[];
}) {
  const app = useApp();
  const { of, who } = props;
  const { run, pending } = useRun<typeof decide>("timeoff.decide");
  const [open, setOpen] = useState(props.open);
  const [comment, setComment] = useState("");
  const what = of.kind ? KIND[of.kind] : "Away";
  const asked = app.waiting.find((l) => l.id === of.id);
  const team = app.list.filter((p) => p.teamId === who.teamId && p.id !== who.id);
  const others = who.teamId ? awayBetween(team, props.near, of.from, of.to) : [];
  const answer = (approve: boolean) =>
    run({ id: of.id, approve, comment: comment.trim() || null }, () => {
      setOpen(false);
      app.say(approve ? "Approved" : "Declined", `${who.name}, ${span(of.from, of.to, app.today)}`);
    });
  return (
    <Popover
      width={288}
      open={open}
      onOpenChange={setOpen}
      label={`${who.name}, ${what}`}
      title={who.name}
      description={`${what}, ${span(of.from, of.to, app.today)}`}
      trigger={
        <button
          type="button"
          style={props.style}
          className={cls(
            "pp-leave",
            of.state === "waiting" && "pp-asked",
            of.kind === "home" && "pp-home2",
          )}
        >
          {gap(of.from, of.to) > 1 ? <span>{what}</span> : null}
        </button>
      }
    >
      <div className="pp-pop">
        <p>
          {count(of.days, "working day")}
          {asked && asked.left !== null ? `, ${asked.left - of.days} left after` : ""}
        </p>
        {of.note ? <p>“{of.note}”</p> : null}
        {team.length > 0 && who.teamId ? (
          <p>
            {others.length > 0
              ? `Also away: ${others.map((p) => first(p.name)).join(", ")}`
              : `Nobody else is away in ${app.team(who.teamId)}`}
          </p>
        ) : null}
        {asked ? (
          <>
            <Input
              aria-label="A word with your answer"
              placeholder="A word with your answer"
              maxLength={500}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
            />
            <div className="pp-pop-end">
              <Button size="sm" variant="primary" disabled={pending} onClick={() => answer(true)}>
                Approve
              </Button>
              <Button size="sm" disabled={pending} onClick={() => answer(false)}>
                Decline
              </Button>
            </div>
          </>
        ) : of.state === "waiting" ? (
          <p>Waiting for an answer.</p>
        ) : null}
      </div>
    </Popover>
  );
}
