// What a customer says enters here, by mail or written down by the team: a new ticket, or an
// answer in one. The time to reply starts, the rules run, the person in charge hears about it.
import { service, type Context } from "@stackforge/sdk";

import type { ContactRow } from "../../customers/index.ts";
import type { MessageFileValue } from "../domain/entities/message.entity.ts";
import {
  newTicket,
  Ticket,
  type NewTicket,
  type TicketRow,
} from "../domain/entities/ticket.entity.ts";
import type { Work } from "./keeper.service.ts";
import type { Post } from "./post.service.ts";
import type { Rulebook } from "./rulebook.service.ts";

export interface Heard {
  /** The mail it came in, when it is one. */
  mailId?: string;
  text: string;
  files: MessageFileValue[];
}

export const intake = service("intake", (ctx: Context) => {
  const { modules, clock, ids, sequences } = ctx;
  const post = ctx.post as Post;
  const rulebook = ctx.rulebook as Rulebook;

  return {
    /** A ticket nobody knows yet, not written. */
    async blank(given: Omit<NewTicket, "id" | "number" | "openedAt">): Promise<TicketRow> {
      return newTicket({
        ...given,
        id: ids.next("tk"),
        number: await sequences.next("ticket"),
        openedAt: clock.now(),
      });
    },

    /** Adds the ticket with the question that opens it. */
    async opened(work: Work, ticket: TicketRow, heard: Heard): Promise<void> {
      const now = clock.now();
      work.open(Ticket.asked(ticket, now, await post.due(ticket.customerId, now)));
      work.say(ticket.id, { kind: "in", ...heard });
      await rulebook.heard(work, ticket.id, "opened", heard.text);
    },

    async wrote(work: Work, ticketId: string, heard: Heard): Promise<void> {
      const now = clock.now();
      const ticket = work.ticket(ticketId);
      work.set(Ticket.asked(ticket, now, await post.due(ticket.customerId, now)));
      work.say(ticketId, { kind: "in", ...heard });
      await rulebook.heard(work, ticketId, "wrote", heard.text);
      const contact: ContactRow = await modules.customers.contact(ticket.contactId);
      await post.tell(
        [ticket.assigneeId],
        ticket,
        `${contact.name} wrote back on #${ticket.number}`,
        heard.text,
      );
    },
  };
});

export type Intake = ReturnType<(typeof intake)["create"]>;
