import { entity, z } from "@stackforge/sdk";

export const PageTitle = z.string().trim().max(200);
export const PageStatus = z.enum(["draft", "review", "published"]);
export const Tag = z.string().trim().min(1).max(60);

/** Set on a page whose subpages show under it as a table or a board, with one property each. */
export const CollectionValue = z.object({ label: Tag, options: z.array(Tag).max(50) });

const PageSchema = z.object({
  id: z.string(),
  /** Null: a private page, for its author and those they share it with. */
  spaceId: z.string().nullable(),
  parentId: z.string().nullable(),
  /** Its place among its neighbours. */
  position: z.number(),
  /** Empty until the page has a name. */
  title: PageTitle,
  /** Answers for what the page says, and checks it again when the time comes. */
  ownerId: z.string(),
  status: PageStatus,
  /** Who asked for a second opinion, while the page waits for it. */
  requestedBy: z.string().nullable(),
  verifiedBy: z.string().nullable(),
  verifiedUntil: z.date().nullable(),
  /** Nobody changes a locked page, until someone unlocks it. */
  locked: z.boolean(),
  collection: CollectionValue.nullable(),
  /** Its value in the collection of its parent. */
  tag: Tag.nullable(),
  editedAt: z.date(),
  editedBy: z.string(),
});

export type PageRow = Readonly<z.output<typeof PageSchema>>;

/** Two places closer than this leave no room for a third one. */
const CLOSE = 1e-6;
export const SPACING = 1024;

export const Page = entity("Page", PageSchema, {
  /** Whether someone vouched for it and that day has passed. */
  isLate(page, now: Date): boolean {
    return page.status === "published" && page.verifiedUntil !== null && page.verifiedUntil <= now;
  },
  /** The page where only its author sees it: nobody vouches for it any more. */
  unpublished(page): PageRow {
    return { ...page, status: "draft", requestedBy: null, verifiedBy: null, verifiedUntil: null };
  },
  /** The ids of a page and of all that is under it, among `all`. */
  branch(page, all: readonly PageRow[]): string[] {
    const under = new Map<string, string[]>();
    for (const { id, parentId } of all)
      if (parentId !== null) under.set(parentId, [...(under.get(parentId) ?? []), id]);
    const found = [page.id];
    for (const id of found) found.push(...(under.get(id) ?? []).filter((x) => !found.includes(x)));
    return found;
  },
  /**
   * The place just before `beforeId` among its new neighbours, or the last one; null when they
   * stand too close and must be spread out first.
   */
  placeAmong(_page, neighbours: readonly PageRow[], beforeId: string | null): number | null {
    const at = beforeId === null ? -1 : neighbours.findIndex((p) => p.id === beforeId);
    if (at === -1) return (neighbours.at(-1)?.position ?? 0) + SPACING;
    const next = neighbours[at]!.position;
    const previous = neighbours[at - 1]?.position ?? next - 2 * SPACING;
    return next - previous < CLOSE ? null : (previous + next) / 2;
  },
});
