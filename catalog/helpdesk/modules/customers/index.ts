// What the customers module offers the tickets: who writes, and for which company.
import { publicApi } from "@stackforge/sdk";

import { Contact, nameFromEmail, type ContactRow } from "./domain/entities/contact.entity.ts";
import { companyDomain, Customer, type CustomerRow } from "./domain/entities/customer.entity.ts";

export type { ContactRow } from "./domain/entities/contact.entity.ts";
export type { CustomerRow } from "./domain/entities/customer.entity.ts";
export { Contact } from "./domain/entities/contact.entity.ts";
export { Customer } from "./domain/entities/customer.entity.ts";

export interface Writer {
  email: string;
  name?: string | undefined;
  /** The company, by name: found, or added as a standard customer. */
  company?: string | undefined;
}

export const customersApi = publicApi("customers", ({ customers, contacts, ids }) => {
  const named = async (name: string): Promise<CustomerRow | undefined> => {
    const wanted = name.trim().toLowerCase();
    const found: CustomerRow[] = await customers.list({
      where: { name: { contains: name.trim() } },
    });
    return found.find((c) => c.name.toLowerCase() === wanted);
  };
  return {
    contact: (id: string): Promise<ContactRow> => contacts.get(id),
    contacts: (idsWanted: readonly string[]): Promise<ContactRow[]> =>
      contacts.list({ where: { id: { in: [...new Set(idsWanted)] } } }),
    customer: (id: string | null): Promise<CustomerRow | null> =>
      id === null ? Promise.resolve(null) : customers.find(id),
    customers: (idsWanted: readonly string[]): Promise<CustomerRow[]> =>
      customers.list({ where: { id: { in: [...new Set(idsWanted)] } } }),
    ofType: async (type: string): Promise<string[]> =>
      (await customers.list({ where: { type } })).map((c: CustomerRow) => c.id),
    /** Contacts and customers whose name or address answers these words. */
    async search(words: string): Promise<{ contactIds: string[]; customers: CustomerRow[] }> {
      const people = await contacts.search(words, { limit: 20 });
      const companies = await customers.search(words, { limit: 20 });
      return {
        contactIds: people.map((r: { row: ContactRow }) => r.row.id),
        customers: companies.map((r: { row: CustomerRow }) => r.row),
      };
    },
    /**
     * The person behind an address, added when they write for the first time: in the company
     * named, else in the one whose domain is that of the address.
     */
    async writer({ email, name, company }: Writer): Promise<ContactRow> {
      const address = email.trim().toLowerCase();
      const known: ContactRow | undefined = (
        await contacts.list({ where: { email: address }, limit: 1 })
      )[0];
      const domain = companyDomain(address);
      let customer: CustomerRow | undefined;
      if (company?.trim()) {
        customer =
          (await named(company)) ??
          (await customers.insert(
            Customer.create({
              id: ids.next("cu"),
              name: company,
              type: "standard",
              managerId: null,
              domain,
            }),
          ));
      } else if (known === undefined && domain !== null) {
        customer = (await customers.list({ where: { domain }, limit: 1 }))[0];
      }
      if (known !== undefined)
        return customer === undefined || customer.id === known.customerId
          ? known
          : contacts.update(Contact.join(known, customer.id));
      return contacts.insert(
        Contact.create({
          id: ids.next("co"),
          customerId: customer?.id ?? null,
          name: name?.trim() || nameFromEmail(address),
          email: address,
        }),
      );
    },
  };
});

/** The queries pages of other modules call, as types (nothing of the server reaches them). */
export type { getCustomer } from "./queries/get-customer.query.ts";
export type { listCustomers } from "./queries/list-customers.query.ts";
export type { listContacts } from "./queries/list-contacts.query.ts";
export type { saveCustomer } from "./actions/save-customer.action.ts";
