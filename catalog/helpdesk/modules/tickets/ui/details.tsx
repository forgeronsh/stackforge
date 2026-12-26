// The right column: who writes, the ticket's properties (each one changes where it is read), then
// what is around it, folded.
import { ArrowUpRight01Icon, XIcon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import type { PriorityLevel } from "@stackforge/ui/glyphs";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { LabelPicker, PersonPicker, PriorityPicker } from "@stackforge/ui/pickers";
import { Link, useAction, useLauncher, type InputOf } from "@stackforge/sdk/pages";
import { useContext, useEffect, useState } from "react";

import { TYPE_NAMES } from "../../../shared/facts.ts";
import { COLORS, useDesk } from "../../../shared/ui/desk.tsx";
import { Fold } from "../../../shared/ui/parts.tsx";
import { peopleOptions, PeopleContext } from "../../../shared/ui/people.tsx";
import { left, moment } from "../../../shared/ui/time.ts";
import type { updateTickets } from "../actions/update-tickets.action.ts";
import type { InboxModel, Opened } from "./use-inbox.ts";

const VIA: Record<Opened["ticket"]["channel"], string> = {
  email: "via email",
  phone: "by phone",
  form: "via a form",
  person: "in person",
  app: "via an app",
};
const STATES = { open: "Open", waiting: "Waiting", snoozed: "Snoozed", solved: "Solved" } as const;

type Change = Omit<InputOf<typeof updateTickets>, "tickets">;

export function Details({ m, opened }: { m: InboxModel; opened: Opened }) {
  const desk = useDesk();
  const people = useContext(PeopleContext);
  const { run } = useAction<typeof updateTickets>("tickets.update");
  const { contact, customer } = opened;
  // What the person just chose shows at once, before the server has it.
  const [wish, setWish] = useState<Partial<Opened["ticket"]>>({});
  useEffect(() => setWish({}), [opened]);
  const t = { ...opened.ticket, ...wish };
  const set = (wished: Partial<Opened["ticket"]>, change: Change) => {
    setWish((w) => ({ ...w, ...wished }));
    void desk
      .attempt(() => run({ tickets: [t.number], ...change }))
      .then((done) => {
        if (done === undefined) setWish({});
      });
  };
  const due = t.state === "open" && t.replyDue !== null ? left(new Date(t.replyDue), m.now) : null;

  return (
    <aside className="hd-details" aria-label="Details">
      <div className="hd-who">
        <Avatar name={contact.name} size={32} />
        <span>
          <b>{contact.name}</b>
          {customer ? (
            <Link to={`/customers/${customer.id}`}>
              {customer.name}
              <Icon icon={ArrowUpRight01Icon} size={10} variant="mono" />
            </Link>
          ) : (
            <span className="fg-faint">{contact.email}</span>
          )}
        </span>
        <IconButton
          className="hd-details-x"
          icon={XIcon}
          label="Hide the details"
          size="sm"
          onClick={() => m.setPanel(false)}
        />
      </div>

      <dl className="fg-props">
        <dt>Assignee</dt>
        <dd>
          <PersonPicker
            label="Assignee"
            people={peopleOptions(people)}
            me={desk.me}
            noneLabel="Nobody yet"
            value={t.assigneeId}
            onChange={(assigneeId) => set({ assigneeId }, { assigneeId })}
          />
        </dd>
        <dt>Priority</dt>
        <dd>
          <PriorityPicker
            value={t.priority as PriorityLevel}
            onChange={(priority) => set({ priority }, { priority })}
          />
        </dd>
        {desk.inboxes.length > 1 ? (
          <>
            <dt>Inbox</dt>
            <dd>
              <SelectMenu
                variant="chip"
                label="Inbox"
                value={t.inboxId}
                options={desk.inboxes.map((x) => ({ value: x.id, label: x.name }))}
                onChange={(inboxId) => {
                  if (inboxId) set({ inboxId }, { inboxId });
                }}
              />
            </dd>
          </>
        ) : null}
        {desk.labels.length ? (
          <>
            <dt>Labels</dt>
            <dd>
              <LabelPicker
                labels={desk.labels.map((l) => ({
                  value: l.id,
                  label: l.name,
                  color: COLORS[l.color].css,
                }))}
                value={t.labelIds}
                onChange={(labelIds) => set({ labelIds }, { labelIds })}
              />
            </dd>
          </>
        ) : null}
        {due ? (
          <>
            <dt>Reply due</dt>
            <dd className="hd-read" data-late={due.haste === "late" || undefined}>
              {due.haste === "late" || !/^\d/.test(due.text) ? due.text : `in ${due.text}`}
            </dd>
          </>
        ) : null}
        {t.state === "snoozed" ? (
          <>
            <dt>Comes back</dt>
            <dd className="hd-read">
              {t.snoozedUntil ? moment(new Date(t.snoozedUntil), m.now) : "when they write"}
            </dd>
          </>
        ) : null}
        <dt>Ticket</dt>
        <dd className="hd-read">
          #{t.number} {VIA[t.channel]}
        </dd>
      </dl>

      <Around opened={opened} />
    </aside>
  );
}

const Line = ({ to, href, a, b }: { to?: string; href?: string; a: string; b: string }) => {
  const inside = (
    <>
      <span className="hd-cut">{a}</span>
      <span className="fg-faint">{b}</span>
    </>
  );
  if (to)
    return (
      <Link className="hd-line" to={to}>
        {inside}
      </Link>
    );
  return href ? (
    <a className="hd-line" href={href}>
      {inside}
    </a>
  ) : (
    <span className="hd-line">{inside}</span>
  );
};

/** What is around the ticket: its issue, the account, the other tickets of the customer. */
function Around({ opened }: { opened: Opened }) {
  const people = useContext(PeopleContext);
  const tasks = useLauncher()?.apps.find((app) => app.id === "tasks")?.url;
  const { ticket, customer, others, sameIssue } = opened;
  return (
    <div className="hd-folds">
      {ticket.issue ? (
        <Fold title="In Tasks" count={1} open>
          <Line
            a={ticket.issue.title}
            b={ticket.issue.key}
            {...(tasks
              ? {
                  href: `${tasks.replace(/\/$/, "")}/issues/${encodeURIComponent(ticket.issue.key)}`,
                }
              : {})}
          />
          {sameIssue.map((x) => (
            <Line
              key={x.id}
              a={`Also: ${x.company ?? x.from}`}
              b={`#${x.number}`}
              to={`/all/${x.number}`}
            />
          ))}
        </Fold>
      ) : null}
      {customer ? (
        <Fold title="Account">
          <Line a="Type" b={TYPE_NAMES[customer.type]} />
          <Line a="Manager" b={people.name(customer.managerId)} />
          <Line a="Writes from" b={opened.contact.email} />
        </Fold>
      ) : null}
      {others.length ? (
        <Fold title="Other tickets" count={others.length}>
          {others.map((x) => (
            <Line key={x.id} a={x.subject} b={STATES[x.state]} to={`/all/${x.number}`} />
          ))}
        </Fold>
      ) : null}
    </div>
  );
}
