import { action, z } from "@stackforge/sdk";

import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, TicketRefs } from "../domain/value-objects/ticket-ref.vo.ts";

export const reopenTickets = action(
  {
    name: "tickets.reopen",
    description: "Bring solved, snoozed or waiting tickets back to the queue.",
    access: "write",
    input: z.object({ tickets: TicketRefs }),
    output: Changed,
  },
  async ({ tickets }, { keeper }) => {
    const all: TicketRow[] = await keeper.all(tickets);
    const me = await keeper.me();
    const work = keeper.begin(all);
    for (const ticket of all) {
      work.set(Ticket.reopen(ticket));
      work.event(ticket.id, `Opened again by ${me}`);
    }
    return { change: await work.save(), numbers: all.map((t) => t.number) };
  },
);
