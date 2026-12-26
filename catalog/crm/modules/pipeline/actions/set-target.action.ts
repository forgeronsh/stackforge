import { action, z } from "@stackforge/sdk";

import { Target } from "../domain/entities/target.entity.ts";

export const setTarget = action(
  {
    name: "pipeline.setTarget",
    description:
      "Set what the team wants to win in a quarter (2026-Q4). It holds for the quarters after it, until another one is set. Null: no target.",
    access: "manage",
    input: z.object({ quarter: Target.shape.id, amount: Target.shape.amount.nullable() }),
    output: Target,
  },
  async ({ quarter, amount }, { targets, realtime }) => {
    await realtime.publish("crm", "changed");
    return targets.save(Target.create({ id: quarter, amount: amount ?? 0 }));
  },
);
