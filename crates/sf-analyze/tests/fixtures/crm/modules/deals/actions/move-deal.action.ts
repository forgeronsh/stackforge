import { action, z } from "@stackforge/sdk";
import { Deal } from "../domain/entities/deal.entity";
import { DealStage } from "../domain/value-objects/amount.vo";

export const moveDeal = action(
  {
    name: "deals.move",
    description: "Move a deal to another stage of the pipeline.",
    access: "write",
    input: z.object({ dealId: z.string(), to: DealStage }),
    output: Deal,
    cliArgs: ["dealId", "to"],
    emits: ["deal.moved"],
  },
  async ({ dealId, to }, { deals, authorize, clock, events }) => {
    const deal = await deals.get(dealId);
    authorize("deal.move", deal);
    const moved = Deal.move(deal, to, clock.now());
    await deals.save(moved);
    events.emit("deal.moved", { dealId, to });
    return moved;
  },
);
