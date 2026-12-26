import { on, trigger } from "@stackforge/sdk";

import { Message, PLAIN } from "../domain/entities/message.entity.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";

/** A reply that never arrived must not look answered: the ticket opens again and says why. */
export const mailCameBack = trigger(
  {
    name: "mail-came-back",
    description: "Open a ticket again when the mail to its customer came back.",
    on: on.mailStatus({ tag: "reply", status: ["bounced", "blocked", "failed"] }),
  },
  async ({ data }, { tickets, messages, clock, realtime }) => {
    const id = `ms_back_${data.id}`;
    const ticket: TicketRow | null = data.thread === null ? null : await tickets.find(data.thread);
    // A second run for the same mail changes nothing.
    if (ticket === null || ticket.mergedIntoId !== null || (await messages.find(id)) !== null)
      return;
    const to = "email" in data.recipient ? data.recipient.email : "the customer";
    const why = data.reason === null ? "" : `: ${data.reason}`;
    await messages.insert(
      Message.create({
        ...PLAIN,
        id,
        ticketId: ticket.id,
        kind: "event",
        text: `The mail to ${to} did not arrive${why}`.slice(0, 1_000),
        at: clock.now(),
      }),
    );
    await tickets.update({ ...Ticket.reopen(ticket), rev: ticket.rev + 1 });
    await realtime.publish("tickets", "changed", { ids: [ticket.id] });
  },
);
