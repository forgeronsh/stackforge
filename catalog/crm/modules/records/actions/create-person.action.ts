import { action } from "@stackforge/sdk";

import { Contact, ContactFields, emailOf } from "../domain/entities/contact.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

const { shape } = ContactFields;

export const createPerson = action(
  {
    name: "records.createPerson",
    description:
      "Add someone to a company: their name, email (no two people share one), job title, phone, and whether they make the decision.",
    access: "write",
    input: ContactFields.pick({ name: true, companyId: true }).extend({
      email: shape.email.default(null),
      role: shape.role.default(""),
      phone: shape.phone.default(""),
      decides: shape.decides.default(false),
    }),
    output: Contact,
  },
  async (input, ctx) => {
    await ctx.companies.get(input.companyId);
    await (ctx.ledger as Ledger).changed();
    return ctx.people.insert(
      Contact.create({
        ...input,
        id: ctx.ids.next("pe"),
        email: emailOf(input.email),
        lastAt: null,
      }),
    );
  },
);
