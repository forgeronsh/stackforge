import { action, domainError, z } from "@stackforge/sdk";

import { Contact, type ContactRow } from "../domain/entities/contact.entity.ts";

export const saveContact = action(
  {
    name: "customers.saveContact",
    description: "Change a person who writes to the desk: their name, or the customer they are at.",
    access: "write",
    input: z.object({
      id: z.string(),
      name: Contact.shape.name.optional(),
      customerId: Contact.shape.customerId.optional(),
    }),
    output: Contact,
    cliArgs: ["id"],
  },
  async ({ id, ...fields }, { contacts, customers }) => {
    const known: ContactRow = await contacts.get(id);
    if (fields.customerId && (await customers.find(fields.customerId)) === null)
      throw domainError("NOT_FOUND", "No customer with this id.");
    return contacts.update(Contact.create({ ...known, ...fields }));
  },
);
