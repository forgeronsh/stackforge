import { query, z } from "@stackforge/sdk";

import { Contact, Customer } from "../../customers/index.ts";
import { Message } from "../domain/entities/message.entity.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { TicketLine } from "../domain/value-objects/ticket-line.vo.ts";
import { TicketRef } from "../domain/value-objects/ticket-ref.vo.ts";

export const getTicket = query(
  {
    name: "tickets.get",
    description:
      "One ticket by number or id: its conversation (in: the customer, out: the team, note and side: never seen by the customer), who writes, the other tickets of the same customer and those linked to the same issue.",
    access: "read",
    input: z.object({ ticket: TicketRef }),
    output: z.object({
      ticket: Ticket,
      contact: Contact,
      customer: Customer.nullable(),
      messages: z.array(Message),
      others: z.array(TicketLine),
      sameIssue: z.array(TicketLine),
      /** The number of the ticket this one was merged into. */
      mergedInto: z.int().nullable(),
    }),
    cliArgs: ["ticket"],
  },
  async (input, { tickets, messages, modules, keeper, lister }) => {
    const ticket: TicketRow = await keeper.find(input.ticket);
    const near = (where: object): Promise<TicketRow[]> =>
      tickets.list({
        where: { AND: [where, { id: { ne: ticket.id }, mergedIntoId: null, spam: false }] },
        orderBy: { lastAt: "desc" },
        limit: 20,
      });
    const others = await near(
      ticket.customerId === null
        ? { contactId: ticket.contactId }
        : { customerId: ticket.customerId },
    );
    const linked = await near({ issue: { ne: null } });
    return {
      ticket,
      contact: await modules.customers.contact(ticket.contactId),
      customer: await modules.customers.customer(ticket.customerId),
      messages: await messages.list({
        where: { ticketId: ticket.id },
        orderBy: { at: "asc", id: "asc" },
        limit: 1_000,
      }),
      others: await lister.lines(others),
      sameIssue: await lister.lines(
        ticket.issue === null ? [] : linked.filter((t) => t.issue?.key === ticket.issue?.key),
      ),
      mergedInto:
        ticket.mergedIntoId === null ? null : (await tickets.find(ticket.mergedIntoId))?.number,
    };
  },
);
