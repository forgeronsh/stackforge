import { entity, z } from "@stackforge/sdk";

import { PageContent } from "../value-objects/page-content.vo.ts";

export const VersionName = z.string().trim().min(1).max(80);

const VersionSchema = z.object({
  id: z.string(),
  pageId: z.string(),
  /** Counts up on each page. */
  number: z.int(),
  authorId: z.string(),
  startedAt: z.date(),
  savedAt: z.date(),
  /** What changed, in one line. */
  summary: z.string().max(200),
  /** A name someone gave it, to find it again. */
  name: VersionName.nullable(),
  content: PageContent,
});

export type VersionRow = Readonly<z.output<typeof VersionSchema>>;

/** After this long without a change, the next one starts a new line in the history. */
const PAUSE = 30 * 60_000;
/** A line of the history covers this long at most. */
const LONGEST = 3 * 60 * 60_000;

/** The page as it was after one person worked on it for a while. */
export const Version = entity("Version", VersionSchema, {
  /** Whether what this person writes now is still the same piece of work. */
  goesOn(version, personId: string, now: Date): boolean {
    return (
      version.authorId === personId &&
      version.name === null &&
      now.getTime() - version.savedAt.getTime() < PAUSE &&
      now.getTime() - version.startedAt.getTime() < LONGEST
    );
  },
});
