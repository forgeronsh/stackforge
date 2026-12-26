import { action, domainError, z } from "@stackforge/sdk";

import { Stage } from "../domain/entities/stage.entity.ts";
import type { Board } from "../services/board.service.ts";

export const orderStages = action(
  {
    name: "pipeline.orderStages",
    description: "Put the open stages of the pipeline in another order: give the id of each one.",
    access: "manage",
    input: z.object({ stageIds: z.array(z.string()).min(1).max(50) }),
    output: z.array(Stage),
  },
  async ({ stageIds }, ctx) => {
    const board = ctx.board as Board;
    const open = (await board.own()).filter((s) => s.end === null);
    const same = new Set(stageIds).size === open.length && stageIds.length === open.length;
    if (!same || !open.every((s) => stageIds.includes(s.id)))
      throw domainError("CONFLICT", "The stages changed meanwhile: look at them again.");
    for (const [i, id] of stageIds.entries()) await ctx.stages.patch(id, { position: i + 1 });
    await ctx.realtime.publish("crm", "changed");
    return board.stages();
  },
);
