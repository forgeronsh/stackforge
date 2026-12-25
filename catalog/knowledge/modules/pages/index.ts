// What the pages module offers the others: a page and who opens it, for the comments, the
// readings and the inbox.
import { publicApi } from "@stackforge/sdk";

import { commentablePage, readablePage } from "../../shared/access.ts";
import type { PageRow } from "./domain/entities/page.entity.ts";

export { Page, type PageRow } from "./domain/entities/page.entity.ts";
export type { DocNode } from "../../shared/doc/doc.ts";

type Who = { id: string; teams: readonly string[] };

export const pagesApi = publicApi("pages", ({ pages, realtime, person, clock }) => ({
  /** The page, or NOT_FOUND for who does not open it. */
  page: (id: string): Promise<PageRow> => pages.get(id),
  /** These pages, without those the person does not open. */
  some: (ids: readonly string[]): Promise<PageRow[]> =>
    pages.list({ where: { id: { in: [...ids] } }, limit: ids.length }),
  /** Whether the person writes the page. */
  writes: async (id: string): Promise<boolean> => (await pages.rights([id]))[id]?.write === true,
  /** Whether the person comments the page. */
  comments: async (id: string): Promise<boolean> =>
    (await pages.count({ AND: [{ id }, commentablePage(person)] })) > 0,
  /** Those who open the page, among these people. */
  readers: async (id: string, among: readonly Who[]): Promise<string[]> => {
    const found: string[] = [];
    for (const who of among)
      if ((await pages.count({ AND: [{ id }, readablePage(who)] })) > 0) found.push(who.id);
    return found;
  },
  /** The person's pages that were vouched for until a day that has passed. */
  late: (): Promise<PageRow[]> =>
    pages.list({
      where: { ownerId: person.id, status: "published", verifiedUntil: { lte: clock.now() } },
      orderBy: { verifiedUntil: "asc" },
      limit: 100,
    }),
  /** The pages that wait for the person's yes. */
  waiting: (): Promise<PageRow[]> =>
    pages.list({
      where: { status: "review", space: { ownerId: person.id } },
      orderBy: { editedAt: "asc" },
      limit: 100,
    }),
  /** Tells the page, where it is open, that something around it changed. */
  changed: (id: string): Promise<void> =>
    realtime.publish("page", "changed", { by: person.id }, { key: id }),
}));

/** The operations the screens of other modules call, as types. */
export type { getPage } from "./queries/get-page.query.ts";
export type { pageTree } from "./queries/page-tree.query.ts";
export type { addFile } from "./actions/add-file.action.ts";
export type { createPage } from "./actions/create-page.action.ts";
export type { erasePage } from "./actions/erase-page.action.ts";
export type { favoritePage } from "./actions/favorite-page.action.ts";
export type { joinPage } from "./actions/join-page.action.ts";
export type { movePage } from "./actions/move-page.action.ts";
export type { nameVersion } from "./actions/name-version.action.ts";
export type { publishPage } from "./actions/publish-page.action.ts";
export type { restorePage } from "./actions/restore-page.action.ts";
export type { restoreVersion } from "./actions/restore-version.action.ts";
export type { sharePage } from "./actions/share-page.action.ts";
export type { trashPage } from "./actions/trash-page.action.ts";
export type { unpublishPage } from "./actions/unpublish-page.action.ts";
export type { updatePage } from "./actions/update-page.action.ts";
export type { verifyPage } from "./actions/verify-page.action.ts";
export type { visitPage } from "./actions/visit-page.action.ts";
export type { writePage } from "./actions/write-page.action.ts";
export type { getFile } from "./queries/get-file.query.ts";
export type { getVersion } from "./queries/get-version.query.ts";
export type { listVersions } from "./queries/list-versions.query.ts";
export type { readPage } from "./queries/read-page.query.ts";
export type { recentPages } from "./queries/recent-pages.query.ts";
export type { searchPages } from "./queries/search-pages.query.ts";
export type { trashedPages } from "./queries/trashed-pages.query.ts";
