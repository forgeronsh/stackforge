import { action, z } from "@stackforge/sdk";

import type { EntryRow } from "../domain/entities/entry.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const undoMove = action(
  {
    name: "records.undoMove",
    description:
      "Take back moves of deals, given the entryIds that records.moveDeals returned: each deal is back where it was, unless it moved again since.",
    access: "write",
    input: z.object({ entryIds: z.array(z.string()).min(1).max(1000) }),
    output: z.object({ undone: z.int() }),
  },
  async ({ entryIds }, ctx) => {
    const ledger = ctx.ledger as Ledger;
    const entries = (await ctx.activity.list({ where: { id: { in: entryIds } } })) as EntryRow[];
    const moves = entries.filter((e) => e.before !== null && e.dealId !== null);
    const deals = await ledger.dealsToChange(moves.map((e) => e.dealId!));
    let undone = 0;
    for (const entry of moves) {
      const deal = deals.find((d) => d.id === entry.dealId)!;
      if (deal.since.getTime() !== entry.at.getTime()) continue;
      await ctx.deals.patch(deal.id, entry.before!);
      await ledger.erase([entry]);
      undone += 1;
    }
    await ledger.changed();
    return { undone };
  },
);
