// A deal: what a company may buy, for how much, and where it stands in the pipeline.
import { entity, z } from "@stackforge/sdk";

import { Day } from "../../../../shared/domain/day.ts";

export const DEAL_SOURCES = [
  "Referral",
  "Website",
  "Trade fair",
  "Outbound",
  "Existing customer",
] as const;

export const DealFields = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(200),
  companyId: z.string(),
  /** The people of the company who take part. */
  personIds: z.array(z.string()).max(50),
  /** In the currency of the CRM. */
  value: z.number().min(0).max(1e12),
  stageId: z.string(),
  /** Its place in the stage, the smallest on top. */
  position: z.number(),
  ownerId: z.string().nullable(),
  /** The day it should be signed. */
  closeOn: Day.nullable(),
  source: z.enum(DEAL_SOURCES).nullable(),
  /** When it entered its stage. */
  since: z.date(),
  /** Why it was lost. */
  reason: z.string().max(60).nullable(),
  /** The day it was won or lost. */
  closedOn: Day.nullable(),
});
export type DealRow = z.output<typeof DealFields>;

/** What a move changes, and what taking it back puts there again. */
export const Place = DealFields.pick({
  stageId: true,
  since: true,
  position: true,
  reason: true,
  closedOn: true,
}).extend({ since: z.coerce.date() });
export type PlaceValue = z.output<typeof Place>;

const GAP = 1024;

export const Deal = entity("Deal", DealFields, {
  /** Into another stage: its days start again, and it is closed or open as the stage says. */
  enter: (
    deal: DealRow,
    stage: { id: string; end: "won" | "lost" | null },
    at: { now: Date; today: string; position: number; reason: string | null },
  ): PlaceValue => ({
    stageId: stage.id,
    position: at.position,
    ...(stage.id === deal.stageId
      ? { since: deal.since, reason: deal.reason, closedOn: deal.closedOn }
      : {
          since: at.now,
          reason: stage.end === "lost" ? at.reason : null,
          closedOn: stage.end === null ? null : at.today,
        }),
  }),
  place: (deal: DealRow): PlaceValue => ({
    stageId: deal.stageId,
    since: deal.since,
    position: deal.position,
    reason: deal.reason,
    closedOn: deal.closedOn,
  }),
});

/** Places for `count` deals between two others; null on a side where there is none. */
export function placesBetween(above: number | null, below: number | null, count: number): number[] {
  const low = above ?? (below === null ? 0 : below - GAP * (count + 1));
  const high = below ?? low + GAP * (count + 1);
  return Array.from({ length: count }, (_, i) => low + ((high - low) * (i + 1)) / (count + 1));
}
