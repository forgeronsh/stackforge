import { action, domainError, z } from "@stackforge/sdk";

import { dayIn } from "../../../shared/domain/day.ts";
import { Deal, placesBetween, type DealRow } from "../domain/entities/deal.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const moveDeals = action(
  {
    name: "records.moveDeals",
    description:
      "Move deals to a stage of the pipeline: above the deal beforeId, or at the end of the stage. Moving to the lost stage needs a reason. Each move is written in the activity; give the entryIds to records.undoMove to take it back.",
    access: "write",
    input: z.object({
      ids: z.array(z.string()).min(1).max(1000),
      stageId: z.string(),
      beforeId: z.string().nullable().default(null),
      reason: z.string().trim().min(1).max(60).optional(),
    }),
    output: z.object({ entryIds: z.array(z.string()) }),
  },
  async ({ ids, stageId, beforeId, reason }, ctx) => {
    const { deals, clock, person } = ctx;
    const ledger = ctx.ledger as Ledger;
    const found = await ledger.dealsToChange(ids);
    const stage = await ledger.pipeline.stage(stageId);
    const names = new Map((await ledger.pipeline.stages()).map((s) => [s.id, s.name]));
    const moving = [...new Set(ids)].map((id) => found.find((d) => d.id === id)!);
    if (stage.end === "lost" && reason === undefined && moving.some((d) => d.stageId !== stageId))
      throw domainError("INVALID_INPUT", "Say why the deal is lost.");

    const others = { stageId, id: { notIn: ids } };
    const before = beforeId === null ? null : await deals.find(beforeId);
    const below = before?.stageId === stageId && !ids.includes(before.id) ? before : null;
    const [above] = (await deals.list({
      where: below === null ? others : { ...others, position: { lt: below.position } },
      orderBy: { position: "desc" },
      limit: 1,
    })) as DealRow[];
    const places = placesBetween(above?.position ?? null, below?.position ?? null, moving.length);

    const now = clock.now();
    const today = dayIn(now, person.timeZone);
    const entryIds: string[] = [];
    for (const [i, deal] of moving.entries()) {
      const at = { now, today, position: places[i]!, reason: reason ?? null };
      await deals.patch(deal.id, Deal.enter(deal, stage, at));
      if (deal.stageId === stageId) continue;
      const entry = await ledger.write({
        kind: stage.end ?? "change",
        companyId: deal.companyId,
        dealId: deal.id,
        // The moment the deal entered the stage: records.undoMove knows the move by it.
        at: now,
        body: stage.end === "lost" ? (reason ?? null) : null,
        fromStage: names.get(deal.stageId) ?? null,
        toStage: stage.name,
        before: Deal.place(deal),
      });
      entryIds.push(entry.id);
    }
    await ledger.changed();
    return { entryIds };
  },
);
