import { action, z } from "@stackforge/sdk";

import { Reading, readingId } from "../domain/entities/reading.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";
import { TicketRef } from "../domain/value-objects/ticket-ref.vo.ts";

export const readTicket = action(
  {
    name: "tickets.read",
    description: "Mark a ticket as read for the person, or as unread.",
    access: "read",
    input: z.object({ ticket: TicketRef, unread: z.boolean().default(false) }),
    output: z.object({ number: z.int() }),
    cliArgs: ["ticket"],
  },
  async (input, { keeper, readings, person, clock }) => {
    const ticket: TicketRow = await keeper.find(input.ticket);
    const id = readingId(ticket.id, person.id);
    // Unread is a look that dates from before everything.
    const at = input.unread ? new Date(0) : clock.now();
    await readings.save(Reading.create({ id, ticketId: ticket.id, personId: person.id, at }));
    return { number: ticket.number };
  },
);
