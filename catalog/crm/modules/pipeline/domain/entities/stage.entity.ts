// A stage of the pipeline: how likely a deal is to be won there, and for how many days it may
// stay before the CRM says that it is not moving. The last two, won and lost, are fixed.
import { entity, z } from "@stackforge/sdk";

const StageFields = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(60),
  position: z.number(),
  /** Chances to win, in percent. */
  odds: z.int().min(0).max(100),
  /** Days after which a deal is not moving. */
  stall: z.int().min(1).max(365),
  end: z.enum(["won", "lost"]).nullable(),
});
export type StageRow = z.output<typeof StageFields>;

const DAY = 86_400_000;

export const Stage = entity("Stage", StageFields, {
  /** Whole days spent in the stage. */
  days: (_stage: StageRow, since: Date, now: Date): number =>
    Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY)),
  /** A deal in this stage since that moment, or before, is not moving. */
  stalledBefore: (stage: StageRow, now: Date): Date =>
    new Date(now.getTime() - (stage.stall + 1) * DAY),
});

/** What a new CRM starts with, until someone changes the pipeline. */
export const DEFAULT_STAGES: readonly StageRow[] = [
  { id: "stg_lead", name: "Lead", position: 1, odds: 10, stall: 14, end: null },
  { id: "stg_qualified", name: "Qualified", position: 2, odds: 25, stall: 14, end: null },
  { id: "stg_visit", name: "Meeting", position: 3, odds: 40, stall: 21, end: null },
  { id: "stg_proposal", name: "Proposal", position: 4, odds: 60, stall: 14, end: null },
  { id: "stg_negotiation", name: "Negotiation", position: 5, odds: 80, stall: 10, end: null },
  { id: "stg_won", name: "Won", position: 1000, odds: 100, stall: 365, end: "won" },
  { id: "stg_lost", name: "Lost", position: 1001, odds: 0, stall: 365, end: "lost" },
];
