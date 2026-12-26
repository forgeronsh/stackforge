import { entity, z } from "@stackforge/sdk";

import { PageContent } from "../value-objects/page-content.vo.ts";

export const VersionName = z.string().trim().min(1).max(80);

const VersionSchema = z.object({
  id: z.string(),
  pageId: z.string(),
  /** Counts up on each page. */
  number: z.int(),
  authorId: z.string(),
  /** Those who wrote it with them. */
  withIds: z.array(z.string()),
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
/** Who joins the open text within this time of the others writes with them. */
const TOGETHER = 2 * 60_000;
/** A line of the history covers this long at most. */
const LONGEST = 3 * 60 * 60_000;

/** The page as it was after some people worked on it for a while. */
export const Version = entity("Version", VersionSchema, {
  /** Whether what these people write now, in the `open` text or not, is the same piece of work. */
  goesOn(version, people: readonly string[], now: Date, open = false): boolean {
    const quiet = now.getTime() - version.savedAt.getTime();
    const known = [version.authorId, ...version.withIds];
    return (
      version.name === null &&
      ((open && quiet < TOGETHER) || (quiet < PAUSE && people.every((id) => known.includes(id)))) &&
      now.getTime() - version.startedAt.getTime() < LONGEST
    );
  },
  /** Those who wrote it with its author, once these people did too. */
  joinedBy(version, people: readonly string[]): string[] {
    return [...new Set([...version.withIds, ...people])].filter((id) => id !== version.authorId);
  },
});
