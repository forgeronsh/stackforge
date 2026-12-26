import { action, domainError, z } from "@stackforge/sdk";

import { CustomChange } from "../../../shared/domain/custom.ts";
import { CompanyFields, websiteOf } from "../domain/entities/company.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const editCompanies = action(
  {
    name: "records.editCompanies",
    description:
      "Change companies: the same fields on each (its name, website, city, type, size, owner, or the fields added by the managers in custom). Fields left out stay.",
    access: "write",
    input: z.object({
      ids: z.array(z.string()).min(1).max(1000),
      set: CompanyFields.omit({ id: true, lastAt: true }).partial().extend({
        custom: CustomChange.optional(),
      }),
    }),
    output: z.object({ changed: z.int() }),
  },
  async ({ ids, set }, ctx) => {
    const { website, ...rest } = set;
    if (ids.length > 1 && (website !== undefined || rest.name !== undefined))
      throw domainError(
        "INVALID_INPUT",
        "Change the name or the website of one company at a time.",
      );
    const change = { ...rest, ...(website === undefined ? {} : { website: websiteOf(website) }) };
    for (const id of ids) await ctx.companies.patch(id, change);
    await (ctx.ledger as Ledger).changed();
    return { changed: ids.length };
  },
);
