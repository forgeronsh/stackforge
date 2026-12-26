import { action, z } from "@stackforge/sdk";

import type { DealRow } from "../domain/entities/deal.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const removeStage = action(
  {
    name: "records.removeStage",
    description:
      "Delete an open stage of the pipeline. Its deals go to the stage before it. records.restoreStage takes it back, with the dealIds returned.",
    access: "manage",
    input: z.object({ stageId: z.string() }),
    output: z.object({ stage: z.string(), to: z.string(), dealIds: z.array(z.string()) }),
  },
  async ({ stageId }, ctx) => {
    const ledger = ctx.ledger as Ledger;
    const { stage, to } = await ledger.pipeline.removeStage(stageId);
    const dealIds: string[] = [];
    for await (const deal of ctx.deals.each({ where: { stageId } }) as AsyncIterable<DealRow>)
      dealIds.push(deal.id);
    if (dealIds.length > 0)
      await ctx.deals.updateMany({ where: { stageId }, set: { stageId: to.id } });
    await ledger.changed();
    return { stage: stage.name, to: to.name, dealIds };
  },
);
