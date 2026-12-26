import { addWorking, openingHours, workingDuration } from "@stackforge/app-kit/hours";
import { entity, z } from "@stackforge/sdk";

export const CUSTOMER_TYPES = ["key", "standard", "small"] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];

/** One row, `desk`: how fast the team answers each type of customer, and when it is open. */
const ServiceTimesSchema = z.object({
  id: z.literal("desk"),
  reply: z.object({ key: workingDuration, standard: workingDuration, small: workingDuration }),
  /** Null: open day and night. */
  hours: openingHours.nullable(),
});

export type ServiceTimesRow = Readonly<z.output<typeof ServiceTimesSchema>>;

export const ServiceTimes = entity("ServiceTimes", ServiceTimesSchema, {
  /** When a message that arrives at `from` must be answered. */
  due: (times, type: CustomerType | null, from: Date): Date =>
    addWorking(from, times.reply[type ?? "standard"], times.hours),
});

/** What a new desk starts with: office hours, one hour for the key accounts. */
export const FIRST_TIMES: ServiceTimesRow = {
  id: "desk",
  reply: { key: "1 hour", standard: "4 hours", small: "1 working day" },
  hours: {
    timeZone: "Europe/Paris",
    week: Object.fromEntries(
      ["mon", "tue", "wed", "thu", "fri"].map((d) => [d, [{ from: "09:00", to: "18:00" }]]),
    ),
    closed: [],
  },
};
