// The small parts every page is made of: a group, a row of 34 px, a face, a status.
import {
  Beach02Icon,
  Clock01Icon,
  Doc01Icon,
  Home01Icon,
  ThermometerIcon,
  UserGroupIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { Link } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Icon } from "@stackforge/ui/icon";
import { Fragment, type ReactNode } from "react";

import type { KindValue } from "../../modules/timeoff/index.ts";
import { useApp, type Entry } from "./store.tsx";
import { isWeekend } from "../days.ts";
import { cls, day } from "./words.ts";

const KIND_ICON: Record<KindValue, IconDefinition> = {
  paid: Beach02Icon,
  rtt: Clock01Icon,
  sick: ThermometerIcon,
  family: UserGroupIcon,
  unpaid: Beach02Icon,
  home: Home01Icon,
  school: Doc01Icon,
};

export const Ico = ({ icon, size = 14 }: { icon: IconDefinition; size?: number }) => (
  <Icon icon={icon} size={size} variant="mono" className="pp-ico" />
);
export const KindIcon = ({ kind }: { kind: KindValue | null }) => (
  <Ico icon={KIND_ICON[kind ?? "paid"]} />
);

/** A group: a name, what one does with it, and rows. No line, the space does the work. */
export function Group(props: {
  title?: string;
  count?: number | string;
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="fg-ap-group">
      {props.title ? (
        <header className="fg-ap-gh">
          <h2>
            {props.title}
            {props.count === undefined ? null : <span className="fg-ap-n">{props.count}</span>}
          </h2>
          {props.end ? <span className="fg-ap-end">{props.end}</span> : null}
        </header>
      ) : null}
      {props.children}
    </section>
  );
}

/** One line of 34 px: what it is, one grey detail, what goes at the end. */
export function Row(props: {
  lead?: ReactNode;
  title: ReactNode;
  note?: ReactNode;
  end?: ReactNode;
  to?: string;
  onClick?: () => void;
  open?: boolean;
  className?: string;
  /** To bring the row back in sight. */
  id?: string;
}) {
  const { to, onClick } = props;
  const body = (
    <>
      {props.lead}
      <span className="pp-rt">{props.title}</span>
      {props.note ? <span className="pp-rn">{props.note}</span> : null}
    </>
  );
  return (
    <div
      id={props.id}
      className={cls("fg-ap-row", !to && !onClick && "pp-still", props.className)}
      data-open={props.open ? "" : undefined}
    >
      {to ? (
        <Link className="pp-rm" to={to}>
          {body}
        </Link>
      ) : onClick ? (
        <button type="button" className="pp-rm" onClick={onClick}>
          {body}
        </button>
      ) : (
        <div className="pp-rm">{body}</div>
      )}
      {props.end ? <span className="fg-ap-meta">{props.end}</span> : null}
    </div>
  );
}

export function Face({ id, size = 20 }: { id: string; size?: number }) {
  return <Avatar name={useApp().people.get(id)?.name ?? "?"} size={size} />;
}

/** Where someone is today. A colleague reads "Away", never why. */
export function Status({ of }: { of: Entry }) {
  const { away, today, holidays } = useApp();
  const leave = away.find((l) => l.personId === of.id);
  const closed = isWeekend(today) || holidays[today] !== undefined;
  if (of.startOn > today)
    return (
      <span className="pp-st">
        <i className="pp-dot pp-soon" />
        Starts {day(of.startOn, today)}
      </span>
    );
  if (leave && leave.kind !== "home")
    return (
      <span className="pp-st">
        <i className="pp-dot" />
        Away
      </span>
    );
  if (closed)
    return (
      <span className="pp-st">
        <i className="pp-dot" />
        Day off
      </span>
    );
  return (
    <span className="pp-st">
      <i className="pp-dot pp-in" />
      {leave ? "Remote today" : "In"}
    </span>
  );
}

const STATE = {
  approved: ["success", "Approved"],
  declined: ["danger", "Declined"],
  waiting: ["warning", "Waiting"],
  cancelled: ["neutral", "Cancelled"],
} as const;

export function State({ of, waits }: { of: keyof typeof STATE; waits?: string }) {
  const [tone, label] = STATE[of];
  return (
    <Badge variant="plain" dot tone={tone}>
      {of === "waiting" && waits ? `Waiting for ${waits}` : label}
    </Badge>
  );
}

/** What is known, in two columns. */
export function Facts({ items }: { items: ([string, ReactNode] | null)[] }) {
  return (
    <dl className="fg-ap-propc">
      {items.map((item) =>
        item ? (
          <Fragment key={item[0]}>
            <dt>{item[0]}</dt>
            <dd>{item[1]}</dd>
          </Fragment>
        ) : null,
      )}
    </dl>
  );
}

/** The days left on each counter, large; nothing while the company does not count them. */
export function Balance(props: {
  left: { paid: number; rtt: number } | null;
  notes?: { paid: string; rtt: string };
}) {
  if (props.left === null) return null;
  return (
    <div className="pp-bal">
      <div>
        <b>{props.left.paid}</b>
        <span>days of paid leave</span>
        {props.notes ? <small>{props.notes.paid}</small> : null}
      </div>
      <div>
        <b>{props.left.rtt}</b>
        <span>RTT</span>
        {props.notes ? <small>{props.notes.rtt}</small> : null}
      </div>
    </div>
  );
}
