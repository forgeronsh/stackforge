// The queue: sorted by when a reply is due, so the next ticket to answer is always the first.
import { XIcon } from "@forgeron/icons";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { Checkbox } from "@stackforge/ui/form";
import { PriorityGlyph, type PriorityLevel } from "@stackforge/ui/glyphs";
import { IconButton } from "@stackforge/ui/identity";
import { PersonPicker } from "@stackforge/ui/pickers";
import { useContext } from "react";

import { COLORS, useDesk } from "../../../shared/ui/desk.tsx";
import { Due, Nothing, Waiting } from "../../../shared/ui/parts.tsx";
import { peopleOptions, PeopleContext, Who } from "../../../shared/ui/people.tsx";
import { groupOf, GROUPS } from "../../../shared/ui/time.ts";
import { SnoozeItems } from "./snooze-items.tsx";
import { NO_FILTER, type InboxModel, type Line, type State } from "./use-inbox.ts";

export function ActiveFilters({ m }: { m: InboxModel }) {
  const { labels } = useDesk();
  const { filters: f, setFilters: set } = m;
  const on = [
    ...(f.unread ? [{ name: "Unread", off: () => set({ ...f, unread: false }) }] : []),
    ...(f.key ? [{ name: "Key accounts", off: () => set({ ...f, key: false }) }] : []),
    ...f.labels.map((id) => ({
      name: labels.find((l) => l.id === id)?.name ?? "Label",
      off: () => set({ ...f, labels: f.labels.filter((x) => x !== id) }),
    })),
  ];
  if (!on.length) return null;
  return (
    <div className="hd-filters">
      {on.map(({ name, off }) => (
        <Badge key={name} variant="outline" onRemove={off} removeLabel={`Remove ${name}`}>
          {name}
        </Badge>
      ))}
    </div>
  );
}

function Row({ m, t }: { m: InboxModel; t: Line }) {
  const picked = m.picked.includes(t.number);
  const here = t.number === m.shown;
  return (
    <div
      className="hd-row"
      data-on={here || undefined}
      data-read={!t.unread || undefined}
      data-picked={picked || undefined}
      data-picking={m.picked.length > 0 || undefined}
      ref={(el) => {
        if (el && here) el.scrollIntoView({ block: "nearest" });
      }}
    >
      <span className="hd-row-mark">
        <i className="hd-dot" />
        <Checkbox
          label=""
          aria-label={`Select #${t.number}`}
          checked={picked}
          onChange={() => m.pick(t.number)}
        />
      </span>
      <button type="button" onClick={() => m.open(t.number)} aria-current={here || undefined}>
        <span className="hd-row-1">
          <span className="hd-row-from">
            <b>{t.from}</b>
            {t.company}
          </span>
          <Due ticket={t} now={m.now} />
        </span>
        <span className="hd-row-2">
          <span className="hd-cut">{t.subject}</span>
          {m.view.place === "my" || !t.assigneeId ? null : <Who id={t.assigneeId} />}
        </span>
      </button>
    </div>
  );
}

const ZERO: Record<State, { title: string; text: string }> = {
  open: { title: "All answered", text: "New tickets land here as they come." },
  waiting: {
    title: "Nobody to wait for",
    text: "Tickets stay here until the customer writes back.",
  },
  snoozed: { title: "Nothing snoozed", text: "Press S on a ticket to see it again later." },
  solved: {
    title: "Nothing solved yet",
    text: "Solved tickets stay here, and open again if the customer writes.",
  },
};

export function Zero({ m }: { m: InboxModel }) {
  if (!m.ready) return <Waiting error={m.error} />;
  const { unread, key, labels } = m.filters;
  if (unread || key || labels.length > 0)
    return (
      <Nothing scene="search" title="No ticket matches" text="Remove a filter to see more.">
        <Button size="sm" onClick={() => m.setFilters(NO_FILTER)}>
          Clear the filters
        </Button>
      </Nothing>
    );
  return <Nothing scene={m.state === "open" ? "done" : "tray"} {...ZERO[m.state]} />;
}

function Bulk({ m }: { m: InboxModel }) {
  const { me } = useDesk();
  const people = useContext(PeopleContext);
  if (!m.picked.length) return null;
  return (
    <div className="fg-selbar hd-bulk" role="toolbar" aria-label="Selected tickets">
      <span className="fg-selbar-n">{m.picked.length} selected</span>
      <PersonPicker
        label="Assign to"
        people={peopleOptions(people)}
        me={me}
        value={null}
        noneLabel="Assign"
        onChange={(id) => {
          if (id) m.assign(m.picked, id, people.name(id));
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="sm" variant="ghost">
              Snooze
            </Button>
          }
        />
        <DropdownMenuContent side="top">
          <SnoozeItems m={m} numbers={m.picked} />
        </DropdownMenuContent>
      </DropdownMenu>
      {m.state === "solved" ? null : (
        <Button size="sm" variant="ghost" onClick={() => m.solve(m.picked)}>
          Solve
        </Button>
      )}
      <IconButton
        icon={XIcon}
        label="Clear the selection"
        size="sm"
        onClick={() => m.setPicked([])}
      />
    </div>
  );
}

export function Queue({ m }: { m: InboxModel }) {
  const dueOf = (t: Line) => (t.replyDue === null ? null : new Date(t.replyDue));
  const groups =
    m.state === "open"
      ? GROUPS.map((name) => ({
          name,
          rows: m.list.filter((t) => groupOf(dueOf(t), m.now) === name),
        }))
      : [{ name: "", rows: m.list }];
  return (
    <section className="hd-queue" aria-label={m.view.name}>
      <ActiveFilters m={m} />
      <div className="hd-rows">
        {groups.map(({ name, rows }) =>
          rows.length ? (
            <section key={name}>
              {name ? (
                <h3 className="hd-group">
                  {name}
                  <span>{rows.length}</span>
                </h3>
              ) : null}
              {rows.map((t) => (
                <Row key={t.id} m={m} t={t} />
              ))}
            </section>
          ) : null,
        )}
        {m.list.length ? null : <Zero m={m} />}
      </div>
      <Bulk m={m} />
    </section>
  );
}

/** The same tickets as lines: to look at many, sort out, plan. */
export function QueueTable({ m }: { m: InboxModel }) {
  const { labels } = useDesk();
  return (
    <div className="fg-list hd-table">
      <ActiveFilters m={m} />
      {m.list.map((t) => (
        <button
          key={t.id}
          type="button"
          className="hd-trow"
          data-read={!t.unread || undefined}
          onClick={() => {
            m.setLayout("split");
            m.open(t.number);
          }}
        >
          <PriorityGlyph level={t.priority as PriorityLevel} />
          <span className="fg-irow-id">{t.number}</span>
          <span className="hd-cut hd-trow-s">{t.subject}</span>
          <span className="hd-cut hd-trow-c">{t.company ?? t.from}</span>
          <span className="hd-trow-l">
            {labels
              .filter((l) => t.labelIds.includes(l.id))
              .map((l) => (
                <Badge key={l.id} variant="plain" tone={COLORS[l.color].tone} dot>
                  {l.name}
                </Badge>
              ))}
          </span>
          <Due ticket={t} now={m.now} />
          <Who id={t.assigneeId} size={20} />
        </button>
      ))}
      {m.list.length ? null : <Zero m={m} />}
    </div>
  );
}
