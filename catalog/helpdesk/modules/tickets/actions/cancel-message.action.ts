import { action, z } from "@stackforge/sdk";

import type { MessageRow } from "../domain/entities/message.entity.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";

export const cancelMessage = action(
  {
    name: "tickets.cancelMessage",
    description:
      "Call back a mail that waits for its hour. Its text comes back, to be written again; the ticket needs a reply again.",
    access: "write",
    input: z.object({ messageId: z.string() }),
    output: z.object({ text: z.string() }),
    cliArgs: ["messageId"],
  },
  async ({ messageId }, { messages, tickets, post, realtime }) => {
    const message: MessageRow = await messages.get(messageId);
    await post.callBack(message);
    await messages.delete(message.id);
    const ticket: TicketRow = await tickets.get(message.ticketId);
    if (message.kind === "out" && ticket.state !== "open" && ticket.mergedIntoId === null) {
      const due =
        ticket.lastInAt === null ? null : await post.due(ticket.customerId, ticket.lastInAt);
      await tickets.update({
        ...Ticket.unanswered(ticket, due, message.first),
        rev: ticket.rev + 1,
      });
    }
    await realtime.publish("tickets", "changed", { ids: [ticket.id] });
    return { text: message.text };
  },
);
