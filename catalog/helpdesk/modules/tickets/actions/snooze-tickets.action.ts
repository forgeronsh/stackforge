import { action, z } from "@stackforge/sdk";

import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, TicketRefs } from "../domain/value-objects/ticket-ref.vo.ts";

export const snoozeTickets = action(
  {
    name: "tickets.snooze",
    description:
      "Put tickets aside until a moment, or until the customer writes when until is null. They come back to the queue by themselves; a message of the customer brings them back sooner.",
    access: "write",
    input: z.object({ tickets: TicketRefs, until: z.date().nullable() }),
    output: Changed,
  },
  async ({ tickets, until }, { keeper, modules, clock }) => {
    const all: TicketRow[] = await keeper.all(tickets);
    const me = await keeper.me();
    const timeZone = (await modules.desk.times()).hours?.timeZone ?? "UTC";
    const when =
      until === null
        ? "the customer writes"
        : new Intl.DateTimeFormat("en-GB", {
            weekday: "long",
            day: "numeric",
            month: "long",
            hour: "2-digit",
            minute: "2-digit",
            timeZone,
          }).format(until);
    const work = keeper.begin(all);
    for (const ticket of all) {
      work.set(Ticket.snooze(ticket, until, clock.now()));
      work.event(ticket.id, `Snoozed until ${when} by ${me}`);
    }
    return { change: await work.save(), numbers: all.map((t) => t.number) };
  },
);
