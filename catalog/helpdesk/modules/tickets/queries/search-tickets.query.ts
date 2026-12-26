import { query, z } from "@stackforge/sdk";

import type { MessageRow } from "../domain/entities/message.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";
import { TicketLine } from "../domain/value-objects/ticket-line.vo.ts";

export const searchTickets = query(
  {
    name: "tickets.search",
    description:
      "Tickets in any state, by number, or by words of their subject, of a message, of the customer's name or address.",
    access: "read",
    input: z.object({
      text: z.string().max(200),
      limit: z.int().min(1).max(50).default(20),
    }),
    output: z.array(TicketLine),
    cliArgs: ["text"],
  },
  async ({ text, limit }, { tickets, messages, modules, lister }) => {
    const words = text.trim();
    if (words === "") {
      const last: TicketRow[] = await tickets.list({
        where: { mergedIntoId: null, spam: false },
        orderBy: { lastAt: "desc" },
        limit,
      });
      return lister.lines(last);
    }
    const number = /^#?(\d{1,9})$/.exec(words)?.[1];
    const where = { mergedIntoId: null };
    const exact: TicketRow[] =
      number === undefined ? [] : await tickets.list({ where: { number: Number(number) } });
    const bySubject: { row: TicketRow }[] = await tickets.search(words, { where, limit });
    const said: { row: MessageRow }[] = await messages.search(words, { limit: 50 });
    const who = await modules.customers.search(words);
    const around: TicketRow[] = await tickets.list({
      where: {
        AND: [
          where,
          {
            OR: [
              { id: { in: said.map((m) => m.row.ticketId) } },
              { contactId: { in: who.contactIds } },
              { customerId: { in: who.customers.map((c: { id: string }) => c.id) } },
            ],
          },
        ],
      },
      orderBy: { lastAt: "desc" },
      limit,
    });
    const found = new Map(
      [...exact, ...bySubject.map((r) => r.row), ...around].map((t) => [t.id, t]),
    );
    return lister.lines([...found.values()].slice(0, limit));
  },
);
