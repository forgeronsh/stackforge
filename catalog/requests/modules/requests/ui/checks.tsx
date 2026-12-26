// What deserves a look before an answer: warnings in full, what was checked behind one line.
import { Alert02Icon, ArrowRight01Icon, Tick02Icon } from "@forgeron/icons";
import type { ResultOf } from "@stackforge/sdk/pages";
import { Icon } from "@stackforge/ui/icon";
import { useState } from "react";

import { Face, usePeople } from "../../../shared/ui/app.tsx";
import type { getRequest } from "../queries/get-request.query.ts";

export type Found = ResultOf<typeof getRequest>;

export function Checks({ warn, ok }: Pick<Found, "warn" | "ok">) {
  const [open, setOpen] = useState(false);
  if (warn.length + ok.length === 0) return null;
  return (
    <div className="rq-checks">
      {warn.map((w) => (
        <p key={w} className="rq-warn">
          <Icon icon={Alert02Icon} size={12} variant="mono" />
          {w}
        </p>
      ))}
      {ok.length > 0 ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon icon={Tick02Icon} size={12} variant="mono" />
          {ok.length} {ok.length > 1 ? "checks" : "check"} passed
          <Icon icon={ArrowRight01Icon} size={12} variant="mono" className="rq-chev" />
        </button>
      ) : null}
      {open ? (
        <ul>
          {ok.map((o) => (
            <li key={o}>{o}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const dayOf = (iso: string) => new Date(iso).getUTCDay();
const letter = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { weekday: "narrow", timeZone: "UTC" });

/** The same team on the days asked for. */
export function TeamDays({ team }: { team: NonNullable<Found["team"]> }) {
  const { first, name } = usePeople();
  const week = (day: string, i: number) => (i > 0 && dayOf(day) === 1 ? "" : undefined);
  return (
    <figure className="rq-fig">
      <figcaption>{team.name}, those days</figcaption>
      <div
        className="rq-team"
        role="img"
        aria-label={team.rows
          .map((r) => `${name(r.id)}: ${r.away.length} of ${team.days.length} days away`)
          .join(". ")}
      >
        <span />
        {team.days.map((d, i) => (
          <span key={d} className="rq-day" data-week={week(d, i)}>
            {letter(d)}
            <b>{Number(d.slice(8))}</b>
          </span>
        ))}
        {team.rows.flatMap((r) => [
          <span key={r.id} className="rq-team-n">
            <Face id={r.id} size={16} />
            <span>{first(r.id).replace(/^you$/, "You")}</span>
          </span>,
          ...team.days.map((d, i) => (
            <i
              key={r.id + d}
              data-away={r.away.includes(d) ? (r.asks ? "asks" : "") : undefined}
              data-week={week(d, i)}
            />
          )),
        ])}
      </div>
      <div className="rq-key">
        <span>
          <i data-away="asks" />
          Asked here
        </span>
        <span>
          <i />
          Already asked by others
        </span>
      </div>
    </figure>
  );
}
