import { entity, z } from "@stackforge/sdk";

const VisitSchema = z.object({
  /** The page, the person and the month: a line for each. */
  id: z.string(),
  pageId: z.string(),
  personId: z.string(),
  /** `2027-01`. */
  month: z.string(),
  times: z.int(),
  lastAt: z.date(),
});

export type VisitRow = Readonly<z.output<typeof VisitSchema>>;

/** The same page opened again this soon is one reading. */
const SAME = 30 * 60_000;

export const monthOf = (at: Date): string => at.toISOString().slice(0, 7);

/** How often a person opened a page in a month. */
export const Visit = entity("Visit", VisitSchema, {
  again(visit, now: Date): VisitRow {
    const same = now.getTime() - visit.lastAt.getTime() < SAME;
    return { ...visit, times: visit.times + (same ? 0 : 1), lastAt: now };
  },
});
