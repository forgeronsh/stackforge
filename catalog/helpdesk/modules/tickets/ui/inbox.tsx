// The inbox: the queue, the ticket, the customer. One header line for the three.
import { Button } from "@stackforge/ui/button";
import { useShortcuts } from "@stackforge/ui/hooks/use-shortcuts";
import { useContext } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { Nothing, Waiting } from "../../../shared/ui/parts.tsx";
import { PeopleContext } from "../../../shared/ui/people.tsx";
import { tomorrowMorning } from "../../../shared/ui/time.ts";
import { Conversation } from "./conversation.tsx";
import { Details } from "./details.tsx";
import { Queue, QueueTable } from "./queue.tsx";
import type { InboxModel } from "./use-inbox.ts";

export function Inbox({ m }: { m: InboxModel }) {
  const desk = useDesk();
  const people = useContext(PeopleContext);
  const { shown, ticket } = m;
  const onShown = (run: (number: number) => void) => () => {
    if (shown !== null) run(shown);
  };
  const solved = (ticket?.ticket ?? m.line)?.state === "solved";
  useShortcuts({
    j: () => m.step(1),
    k: () => m.step(-1),
    arrowdown: () => m.step(1),
    arrowup: () => m.step(-1),
    e: onShown((n) => (solved ? m.reopen(n) : m.solve([n]))),
    s: onShown((n) => m.snooze([n], tomorrowMorning(new Date()))),
    i: onShown((n) => m.assign([n], desk.me, people.name(desk.me))),
    x: onShown(m.pick),
    "]": () => m.setPanel(!m.panel),
  });
  if (m.layout === "table") return <QueueTable m={m} />;
  return (
    <div className="hd-cols hd-inbox">
      <Queue m={m} />
      {ticket ? (
        <Conversation key={ticket.ticket.id} m={m} opened={ticket} />
      ) : (
        <div className="hd-conv">
          {shown === null ? null : m.missing ? (
            <Nothing title={`No ticket #${shown}`} text="It may have been merged or deleted.">
              <Button size="sm" onClick={m.back}>
                Back to the list
              </Button>
            </Nothing>
          ) : (
            <Waiting />
          )}
        </div>
      )}
      {ticket && m.panel ? <Details key={`d${ticket.ticket.id}`} m={m} opened={ticket} /> : null}
    </div>
  );
}
