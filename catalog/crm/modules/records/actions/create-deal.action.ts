import { action, domainError } from "@stackforge/sdk";

import { dayIn } from "../../../shared/domain/day.ts";
import { Deal, DealFields, placesBetween } from "../domain/entities/deal.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

const { shape } = DealFields;

export const createDeal = action(
  {
    name: "records.createDeal",
    description:
      "Open a deal with a company: its name, its value, its stage (the first one unless said), the day it should be signed, where it comes from, who takes part, and its owner, who is you unless said.",
    access: "write",
    input: DealFields.pick({ name: true, companyId: true }).extend({
      value: shape.value.default(0),
      stageId: shape.stageId.optional(),
      closeOn: shape.closeOn.default(null),
      source: shape.source.default(null),
      personIds: shape.personIds.default([]),
      ownerId: shape.ownerId.optional(),
    }),
    output: Deal,
  },
  async ({ stageId, ownerId, ...input }, ctx) => {
    const { deals, companies, ids, clock, person } = ctx;
    const ledger = ctx.ledger as Ledger;
    await companies.get(input.companyId);
    const all = await ledger.pipeline.stages();
    const stage = stageId === undefined ? all[0]! : await ledger.pipeline.stage(stageId);
    if (stage.end === "lost") throw domainError("INVALID_INPUT", "A new deal is not lost yet.");
    const [top] = await deals.list({
      where: { stageId: stage.id },
      orderBy: { position: "asc" },
      limit: 1,
    });
    const now = clock.now();
    const deal = await deals.insert(
      Deal.create({
        ...input,
        id: ids.next("de"),
        stageId: stage.id,
        position: placesBetween(null, top?.position ?? null, 1)[0]!,
        ownerId: ownerId === undefined ? person.id : ownerId,
        since: now,
        reason: null,
        closedOn: stage.end === null ? null : dayIn(now, person.timeZone),
      }),
    );
    await ledger.write({ kind: "new", companyId: deal.companyId, dealId: deal.id });
    await ledger.changed();
    return deal;
  },
);
