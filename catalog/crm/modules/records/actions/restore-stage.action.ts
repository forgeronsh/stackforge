import { action, z } from "@stackforge/sdk";

import type { Ledger } from "../services/ledger.service.ts";

export const restoreStage = action(
  {
    name: "records.restoreStage",
    description:
      "Bring back a stage of the pipeline that was deleted, with the deals that were in it.",
    access: "manage",
    input: z.object({ stageId: z.string(), dealIds: z.array(z.string()).max(10_000).default([]) }),
    output: z.object({ stage: z.string() }),
  },
  async ({ stageId, dealIds }, ctx) => {
    const ledger = ctx.ledger as Ledger;
    const stage = await ledger.pipeline.restoreStage(stageId);
    for (const id of dealIds) if (await ctx.deals.find(id)) await ctx.deals.patch(id, { stageId });
    await ledger.changed();
    return { stage: stage.name };
  },
);
