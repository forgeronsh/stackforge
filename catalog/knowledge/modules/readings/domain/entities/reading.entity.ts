import { entity, z } from "@stackforge/sdk";

const ReadingSchema = z.object({
  id: z.string(),
  pageId: z.string(),
  /** Who is asked: everyone, a team (`team:<id>`) or one person. */
  subject: z.string().min(1).max(100),
  askedBy: z.string(),
  askedAt: z.date(),
  /** `2027-01-20`, or null: when they can. */
  dueOn: z.iso.date().nullable(),
});

export type ReadingRow = Readonly<z.output<typeof ReadingSchema>>;

export const Reading = entity("Reading", ReadingSchema, {
  /** Whether the day it was asked for has passed. */
  isLate(reading, now: Date): boolean {
    return reading.dueOn !== null && now.toISOString().slice(0, 10) > reading.dueOn;
  },
});
