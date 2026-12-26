// What the inbox shows and what its keys do: the queue of a view, the ticket on screen, the
// selection. Solving or snoozing moves on to the next ticket at once; Undo comes back to it.
import type { ResultOf } from "@stackforge/sdk/pages";
import { navigate, useAction } from "@stackforge/sdk/pages";
import { useEffect, useMemo, useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { useNow } from "../../../shared/ui/parts.tsx";
import { readAhead, useRead } from "../../../shared/ui/read.ts";
import { moment } from "../../../shared/ui/time.ts";
import type { readTicket } from "../actions/read-ticket.action.ts";
import type { reopenTickets } from "../actions/reopen-tickets.action.ts";
import type { snoozeTickets } from "../actions/snooze-tickets.action.ts";
import type { solveTickets } from "../actions/solve-tickets.action.ts";
import type { updateTickets } from "../actions/update-tickets.action.ts";
import type { getTicket } from "../queries/get-ticket.query.ts";
import type { listTickets } from "../queries/list-tickets.query.ts";

export type Line = ResultOf<typeof listTickets>["tickets"][number];
export type Opened = ResultOf<typeof getTicket>;
export type State = Line["state"];

export interface Filters {
  labels: string[];
  key: boolean;
  unread: boolean;
}
export const NO_FILTER: Filters = { labels: [], key: false, unread: false };

export interface View {
  /** The first part of the address: my, unassigned, all, or the place of an inbox. */
  place: string;
  name: string;
  /** What the queue is asked for. */
  only: { assignee?: string; inboxId?: string };
}

const wide = (width: number) => typeof window !== "undefined" && window.innerWidth > width;
const count = (numbers: readonly number[]) =>
  numbers.length === 1 ? `#${numbers[0]}` : `${numbers.length} tickets`;

export function useInbox(view: View, wanted: number | null) {
  const desk = useDesk();
  const now = useNow();
  const [state, setState] = useState<State>("open");
  const [filters, setFilters] = useState(NO_FILTER);
  const [picked, setPicked] = useState<number[]>([]);
  const [panel, setPanel] = useState(() => wide(1240));
  const [layout, setLayout] = useState<"split" | "table">("split");
  /** On their way out of the list, before the server says so. */
  const [gone, setGone] = useState<readonly number[]>([]);

  const solving = useAction<typeof solveTickets>("tickets.solve");
  const reopening = useAction<typeof reopenTickets>("tickets.reopen");
  const snoozing = useAction<typeof snoozeTickets>("tickets.snooze");
  const updating = useAction<typeof updateTickets>("tickets.update");
  const reading = useAction<typeof readTicket>("tickets.read");

  const found = useRead<typeof listTickets>(
    "tickets.list",
    {
      ...view.only,
      state,
      labelIds: filters.labels,
      unread: filters.unread,
      ...(filters.key ? { customerType: "key" as const } : {}),
    },
    { live: "tickets" },
  );
  useEffect(() => setGone([]), [found.data]);
  const list = useMemo(
    () => (found.data?.tickets ?? []).filter((t) => !gone.includes(t.number)),
    [found.data, gone],
  );
  const shown = wanted ?? list[0]?.number ?? null;
  const line = list.find((t) => t.number === shown);

  // A ticket opened from elsewhere (a customer, a notification) brings its own state with it: once,
  // so that solving the ticket on screen does not move the list.
  // Without a ticket to show, the hook asks for the counts the menu already has.
  const opened = useRead<typeof getTicket>(
    shown === null ? "tickets.counts" : "tickets.get",
    shown === null ? ({} as { ticket: number }) : { ticket: shown },
    { live: "tickets" },
  );
  const ticket = opened.data?.ticket?.number === shown ? opened.data : undefined;
  const [followed, setFollowed] = useState<number | null>(null);
  useEffect(() => {
    if (wanted === null || ticket === undefined || followed === wanted) return;
    setFollowed(wanted);
    if (!line) setState(ticket.ticket.state);
  }, [wanted, ticket, followed, line]);

  // Opening a ticket reads it, and so does a new message while it is on screen. Keyed on the
  // message: "Mark as unread" stays until the person comes back to it.
  const lastIn = ticket?.ticket.lastInAt ?? null;
  const unread = line?.unread ?? false;
  const { run: read } = reading;
  const listed = line !== undefined;
  const inSight = wanted !== null || wide(980);
  useEffect(() => {
    if (shown !== null && lastIn !== null && unread && inSight)
      void read({ ticket: shown }).catch(() => {});
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, lastIn, listed, inSight]);

  const at = list.findIndex((t) => t.number === shown);
  const next = list[at + 1] ?? list[at - 1];
  useEffect(() => {
    if (next) readAhead<typeof getTicket>("tickets.get", { ticket: next.number });
  }, [next]);

  const go = (number: number | null) =>
    navigate(number === null ? `/${view.place}` : `/${view.place}/${number}`);
  const open = (number: number) => {
    if (!wide(980)) setPanel(false);
    setFollowed(number);
    go(number);
  };
  const step = (by: number) => {
    const to = list[at + by];
    if (to) open(to.number);
  };

  /** Runs what takes tickets out of the list; the ticket on screen gives way to the next one. */
  const leave = (
    numbers: readonly number[],
    run: () => Promise<{ change: string }>,
    said: string,
    /** Runs when it is taken back, or when it did not work. */
    back?: () => void,
  ) => {
    const here = shown !== null && numbers.includes(shown) ? shown : null;
    if (here !== null) {
      const after = list.slice(at + 1).find((t) => !numbers.includes(t.number));
      const before = list.slice(0, at).findLast((t) => !numbers.includes(t.number));
      const to = (after ?? before)?.number ?? null;
      setFollowed(to);
      // On a phone the list comes back; beside the list, the next one opens.
      go(wide(980) ? to : null);
    }
    setGone(numbers);
    setPicked([]);
    const comeBack = () => {
      back?.();
      setGone([]);
      if (here !== null) open(here);
    };
    void desk.act(run, said, comeBack).then((done) => {
      if (!done) comeBack();
    });
  };
  const solve = (numbers: readonly number[], spam = false) =>
    leave(
      numbers,
      () => solving.run({ tickets: [...numbers], spam }),
      spam ? "Moved to spam" : `${count(numbers)} solved`,
    );
  const reopen = (number: number) =>
    leave([number], () => reopening.run({ tickets: [number] }), `#${number} is open again`);
  const snooze = (numbers: readonly number[], until: Date | null) =>
    leave(
      numbers,
      () => snoozing.run({ tickets: [...numbers], until }),
      until === null ? "Back when they write" : `Back ${moment(until, now)}`,
    );
  const assign = (numbers: readonly number[], assigneeId: string, name: string) => {
    const run = () => updating.run({ tickets: [...numbers], assigneeId });
    const said = `${count(numbers)} assigned to ${assigneeId === desk.me ? "you" : name}`;
    // Assigned to someone else, a ticket leaves the views it no longer belongs to.
    const { assignee } = view.only;
    if (assignee === "none" || (assignee === "me" && assigneeId !== desk.me))
      leave(numbers, run, said);
    else {
      setPicked([]);
      void desk.act(run, said);
    }
  };

  return {
    view,
    now,
    state,
    setState: (to: State) => {
      setState(to);
      setPicked([]);
      setFollowed(null);
      go(null);
    },
    filters,
    setFilters,
    picked,
    setPicked,
    pick: (number: number) =>
      setPicked(picked.includes(number) ? picked.filter((x) => x !== number) : [...picked, number]),
    panel,
    setPanel,
    layout,
    setLayout,
    counts: found.data?.counts,
    ready: found.data !== undefined,
    error: found.error,
    list,
    /** The number of the ticket on screen, its line in the queue, and all of it once read. */
    shown,
    line,
    ticket,
    missing: opened.error,
    /** Whether the address names a ticket: on a phone, it covers the list. */
    reading: wanted !== null,
    next: list[at + 1] ?? null,
    open,
    step,
    back: () => go(null),
    leave,
    solve,
    reopen,
    snooze,
    assign,
    unread: (number: number) => {
      void desk.attempt(() => read({ ticket: number, unread: true }), "Marked as unread");
    },
  };
}

export type InboxModel = ReturnType<typeof useInbox>;
