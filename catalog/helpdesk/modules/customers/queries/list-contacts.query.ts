import { query, z } from "@stackforge/sdk";

import { Contact, type ContactRow } from "../domain/entities/contact.entity.ts";
import type { CustomerRow } from "../domain/entities/customer.entity.ts";

export const listContacts = query(
  {
    name: "customers.contacts",
    description: "The people who write to the desk, by name or by words of their name or address.",
    access: "read",
    input: z.object({ search: z.string().max(200).default("") }),
    output: z.array(z.object({ ...Contact.shape, company: z.string().nullable() })),
    cliArgs: ["search"],
  },
  async ({ search }, { contacts, customers }) => {
    const rows: ContactRow[] = search.trim()
      ? (await contacts.search(search, { limit: 50 })).map((r: { row: ContactRow }) => r.row)
      : await contacts.list({ orderBy: { name: "a-z" }, limit: 200 });
    const of = [...new Set(rows.flatMap((c) => c.customerId ?? []))];
    const names = new Map(
      (await customers.list({ where: { id: { in: of } } })).map((c: CustomerRow) => [c.id, c.name]),
    );
    return rows.map((c) => ({ ...c, company: names.get(c.customerId ?? "") ?? null }));
  },
);
