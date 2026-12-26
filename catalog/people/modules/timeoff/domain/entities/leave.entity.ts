import { entity, z } from "@stackforge/sdk";

import { DAY_PATTERN, workedDays, type Region } from "../../../../shared/days.ts";

export const Kind = z.enum(["paid", "rtt", "sick", "family", "unpaid", "home", "school"]);
export type KindValue = z.output<typeof Kind>;
/** The kinds one asks for. Being sick is told, not asked. */
export const AskedKind = Kind.exclude(["sick"]);

export const Counter = z.enum(["paid", "rtt"]);
export type CounterValue = z.output<typeof Counter>;

export const LeaveState = z.enum(["waiting", "approved", "declined", "cancelled"]);

const Day = z.string().regex(DAY_PATTERN, "A day is written YYYY-MM-DD.");
const UNDO = 10 * 60_000;

const LeaveSchema = z.object({
  id: z.string(),
  personId: z.string(),
  /** Null for who may only know that the person is away. */
  kind: Kind.nullable(),
  from: Day,
  to: Day,
  /** Half of a single day. */
  half: z.boolean(),
  /** The working days it costs. */
  days: z.number(),
  state: LeaveState,
  /** What the person writes to who decides. */
  note: z.string().max(500).nullable(),
  /** Who decided, and what they answered. */
  decidedBy: z.string().nullable(),
  answer: z.string().max(500).nullable(),
  certificateKey: z.string().nullable(),
  /** The state before it was cancelled, to take the cancelling back. */
  before: LeaveState.nullable(),
  cancelledAt: z.date().nullable(),
});
export type LeaveRow = Readonly<z.output<typeof LeaveSchema>>;

export const Leave = entity("Leave", LeaveSchema, {
  /** Whether it takes days from the calendar: asked or booked. */
  holds: (leave): boolean => leave.state === "waiting" || leave.state === "approved",
  /** A cancelling is taken back for ten minutes. */
  canRestore: (leave, now: Date): boolean =>
    leave.state === "cancelled" &&
    leave.cancelledAt !== null &&
    now.getTime() - leave.cancelledAt.getTime() < UNDO,
  /** The working days it costs between two days. */
  within: (leave, from: string, to: string, region: Region): number => {
    const days = workedDays(
      leave.from > from ? leave.from : from,
      leave.to < to ? leave.to : to,
      region,
    ).length;
    return leave.half ? days / 2 : days;
  },
});

/** What a time off costs, in working days. */
export const costOf = (from: string, to: string, half: boolean, region: Region): number => {
  const days = workedDays(from, to, region).length;
  return half && from === to ? days / 2 : days;
};
