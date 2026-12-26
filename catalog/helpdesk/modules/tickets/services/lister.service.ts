// Turns tickets into the lines of a list: the names of the customers, what is not read yet.
import { service, type Context } from "@stackforge/sdk";

import type { ContactRow, CustomerRow } from "../../customers/index.ts";
import { Reading, readingId, type ReadingRow } from "../domain/entities/reading.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";
import type { TicketLineValue } from "../domain/value-objects/ticket-line.vo.ts";

export const lister = service("lister", (ctx: Context) => {
  const { modules, readings, person } = ctx;
  return {
    async lines(rows: readonly TicketRow[]): Promise<TicketLineValue[]> {
      const contacts: ContactRow[] = await modules.customers.contacts(rows.map((t) => t.contactId));
      const customers: CustomerRow[] = await modules.customers.customers(
        rows.flatMap((t) => t.customerId ?? []),
      );
      const looks: ReadingRow[] = await readings.list({
        where: { id: { in: rows.map((t) => readingId(t.id, person.id)) } },
      });
      const from = new Map(contacts.map((c) => [c.id, c.name]));
      const company = new Map(customers.map((c) => [c.id, c]));
      const seen = new Map(looks.map((r) => [r.ticketId, r]));
      return rows.map((t) => {
        const look = seen.get(t.id);
        const customer = company.get(t.customerId ?? "");
        return {
          ...t,
          from: from.get(t.contactId) ?? "Someone",
          company: customer?.name ?? null,
          customerType: customer?.type ?? null,
          unread: look === undefined ? t.lastInAt !== null : Reading.behind(look, t.lastInAt),
        };
      });
    },
  };
});

export type Lister = ReturnType<(typeof lister)["create"]>;
