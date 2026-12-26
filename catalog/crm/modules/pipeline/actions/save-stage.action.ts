import { action, domainError, z } from "@stackforge/sdk";

import { Stage } from "../domain/entities/stage.entity.ts";
import type { Board } from "../services/board.service.ts";

const { name, odds, stall } = Stage.shape;

export const saveStage = action(
  {
    name: "pipeline.saveStage",
    description:
      "Change an open stage of the pipeline (its name, its odds in percent, the days before a deal is not moving), or add one at the end when no stageId is given.",
    access: "manage",
    input: z.object({
      stageId: z.string().optional(),
      name: name.optional(),
      odds: odds.optional(),
      stall: stall.optional(),
    }),
    output: Stage,
  },
  async ({ stageId, ...set }, ctx) => {
    const { stages, ids, realtime } = ctx;
    const all = await (ctx.board as Board).own();
    await realtime.publish("crm", "changed");
    if (stageId !== undefined) {
      const stage = all.find((s) => s.id === stageId);
      if (stage === undefined || stage.end !== null)
        throw domainError("NOT_FOUND", "This stage does not exist, or is fixed.");
      return stages.patch(stageId, set);
    }
    if (set.name === undefined) throw domainError("INVALID_INPUT", "Name the new stage.");
    const last = all.filter((s) => s.end === null).at(-1);
    return stages.insert(
      Stage.create({
        id: ids.next("stg"),
        name: set.name,
        position: (last?.position ?? 0) + 1,
        odds: set.odds ?? 50,
        stall: set.stall ?? 14,
        end: null,
      }),
    );
  },
);
