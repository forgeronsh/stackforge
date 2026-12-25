import { action, z } from "@stackforge/sdk";

import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, TicketRefs } from "../domain/value-objects/ticket-ref.vo.ts";

export const solveTickets = action(
  {
    name: "tickets.solve",
    description:
      "Solve tickets. spam: true reports them as spam instead: they leave the reports. A customer who writes again opens the ticket again.",
    access: "write",
    input: z.object({ tickets: TicketRefs, spam: z.boolean().default(false) }),
    output: Changed,
  },
  async ({ tickets, spam }, { keeper, clock }) => {
    const all: TicketRow[] = await keeper.all(tickets);
    const me = await keeper.me();
    const work = keeper.begin(all);
    for (const ticket of all) {
      work.set({ ...Ticket.solve(ticket, clock.now()), spam });
      work.event(ticket.id, `${spam ? "Reported as spam" : "Solved"} by ${me}`);
    }
    return { change: await work.save(), numbers: all.map((t) => t.number) };
  },
);
