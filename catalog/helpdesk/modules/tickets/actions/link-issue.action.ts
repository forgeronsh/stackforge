import { action, z } from "@stackforge/sdk";

import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, TicketRefs } from "../domain/value-objects/ticket-ref.vo.ts";

export const linkIssue = action(
  {
    name: "tickets.linkIssue",
    description:
      "Link tickets to an issue that already exists in Tasks (OPS-142), or take the link off with null. Tickets linked to the same issue show each other.",
    access: "write",
    input: z.object({ tickets: TicketRefs, issue: Ticket.shape.issue }),
    output: Changed,
  },
  async ({ tickets, issue }, { keeper }) => {
    const all: TicketRow[] = await keeper.all(tickets);
    const me = await keeper.me();
    const work = keeper.begin(all);
    for (const ticket of all) {
      work.set(Ticket.create({ ...ticket, issue }));
      if (issue !== null) work.event(ticket.id, `Linked to ${issue.key} by ${me}`);
    }
    return { change: await work.save(), numbers: all.map((t) => t.number) };
  },
);
