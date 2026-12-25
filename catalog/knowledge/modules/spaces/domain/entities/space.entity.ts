import { entity, z } from "@stackforge/sdk";

export const SpaceName = z.string().trim().min(1).max(80);

/** The drawings a space can wear, from the Forgeron Stamps. */
export const Stamp = z.string().regex(/^[a-z0-9-]{1,40}$/);

const SpaceSchema = z.object({
  id: z.string(),
  name: SpaceName,
  stamp: Stamp,
  description: z.string().trim().max(300),
  /** Sets the space up, and reads new pages first when `approval` is on. */
  ownerId: z.string(),
  /** A second person says yes: only the owner publishes, the others ask. */
  approval: z.boolean(),
  /** After how many months a verified page needs another look. */
  verifyMonths: z.int().min(1).max(24),
});

export type SpaceRow = Readonly<z.output<typeof SpaceSchema>>;

export const Space = entity("Space", SpaceSchema, {
  /** Whether this person has to ask before a page of the space is published. */
  asksFirst(space, personId: string): boolean {
    return space.approval && space.ownerId !== personId;
  },
  /** The day a page verified now needs another look. */
  verifiedUntil(space, now: Date): Date {
    const until = new Date(now);
    const day = until.getUTCDate();
    until.setUTCDate(1);
    until.setUTCMonth(until.getUTCMonth() + space.verifyMonths);
    const last = new Date(Date.UTC(until.getUTCFullYear(), until.getUTCMonth() + 1, 0));
    until.setUTCDate(Math.min(day, last.getUTCDate()));
    return until;
  },
});
