import { action, domainError, z } from "@stackforge/sdk";

import type { MessageRow } from "../domain/entities/message.entity.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, TicketRef } from "../domain/value-objects/ticket-ref.vo.ts";

export const mergeTickets = action(
  {
    name: "tickets.merge",
    description:
      "Merge a ticket into another about the same thing: its messages move there, and it is solved.",
    access: "write",
    input: z.object({ ticket: TicketRef, into: TicketRef }),
    output: Changed,
    cliArgs: ["ticket", "into"],
  },
  async (input, { keeper, messages, clock }) => {
    const [from, into]: TicketRow[] = await keeper.all([input.ticket, input.into]);
    if (from === undefined || into === undefined)
      throw domainError("INVALID_INPUT", "Choose another ticket to merge into.");
    const rows: MessageRow[] = await messages.list({ where: { ticketId: from.id } });
    const me = await keeper.me();
    const work = keeper.begin([from, into]);
    work.set(Ticket.absorb(into, from));
    work.set(Ticket.create({ ...Ticket.solve(from, clock.now()), mergedIntoId: into.id }));
    // A mail on its way finds its ticket by the message, so it leaves from the new one.
    work.move(rows, into.id);
    work.event(from.id, `Merged into #${into.number} by ${me}`);
    work.event(into.id, `#${from.number} merged here by ${me}`);
    return { change: await work.save(), numbers: [from.number, into.number] };
  },
);
