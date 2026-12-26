import { entity, z } from "@stackforge/sdk";

const ReadingSchema = z.object({
  /** `<ticket>:<person>`. */
  id: z.string(),
  ticketId: z.string(),
  personId: z.string(),
  at: z.date(),
});

export type ReadingRow = Readonly<z.output<typeof ReadingSchema>>;

export const Reading = entity("Reading", ReadingSchema, {
  /** Whether the customer wrote after this person last looked. */
  behind: (reading, lastInAt: Date | null): boolean => lastInAt !== null && lastInAt > reading.at,
});

export const readingId = (ticketId: string, personId: string): string => `${ticketId}:${personId}`;
