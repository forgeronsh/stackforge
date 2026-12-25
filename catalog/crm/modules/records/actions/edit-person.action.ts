import { action, z } from "@stackforge/sdk";

import { CustomChange } from "../../../shared/domain/custom.ts";
import { Contact, ContactFields, emailOf } from "../domain/entities/contact.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const editPerson = action(
  {
    name: "records.editPerson",
    description:
      "Change someone: their name, job title, company, email, phone, whether they make the decision, or the fields added by the managers in custom. Fields left out stay.",
    access: "write",
    input: z.object({
      personId: z.string(),
      set: ContactFields.omit({ id: true, lastAt: true }).partial().extend({
        custom: CustomChange.optional(),
      }),
    }),
    output: Contact,
  },
  async ({ personId, set }, ctx) => {
    const { email, ...rest } = set;
    if (rest.companyId !== undefined) await ctx.companies.get(rest.companyId);
    await (ctx.ledger as Ledger).changed();
    return ctx.people.patch(personId, {
      ...rest,
      ...(email === undefined ? {} : { email: emailOf(email) }),
    });
  },
);
