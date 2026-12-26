import { action, domainError, z } from "@stackforge/sdk";

import { CustomChange } from "../../../shared/domain/custom.ts";
import { DealFields } from "../domain/entities/deal.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const editDeals = action(
  {
    name: "records.editDeals",
    description:
      "Change deals: the same fields on each (name, value, day it should be signed, owner, source, people who take part, or the fields added by the managers in custom). Fields left out stay. To change the stage, use records.moveDeals.",
    access: "write",
    input: z.object({
      ids: z.array(z.string()).min(1).max(1000),
      set: DealFields.pick({
        name: true,
        value: true,
        closeOn: true,
        ownerId: true,
        source: true,
        personIds: true,
      })
        .partial()
        .extend({ custom: CustomChange.optional() }),
    }),
    output: z.object({ changed: z.int() }),
  },
  async ({ ids, set }, ctx) => {
    const ledger = ctx.ledger as Ledger;
    if (ids.length > 1 && (set.name !== undefined || set.personIds !== undefined))
      throw domainError("INVALID_INPUT", "Change the name or the people of one deal at a time.");
    const found = await ledger.dealsToChange(ids);
    for (const { id } of found) await ctx.deals.patch(id, set);
    await ledger.changed();
    return { changed: found.length };
  },
);
