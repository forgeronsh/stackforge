// The app mounted in memory for the tests: every declaration of every module, on HostFake.
import { testApp, type TestApp } from "@stackforge/sdk/testing";

import knowledge from "./app.ts";
import { addComment } from "./modules/comments/actions/add-comment.action.ts";
import { deleteComment } from "./modules/comments/actions/delete-comment.action.ts";
import { editComment } from "./modules/comments/actions/edit-comment.action.ts";
import { settleComment } from "./modules/comments/actions/settle-comment.action.ts";
import { comments } from "./modules/comments/data/tables/comments.table.ts";
import { commentTold } from "./modules/comments/events/comment-told.event.ts";
import { commentPolicy } from "./modules/comments/policies/comment.policy.ts";
import { listComments } from "./modules/comments/queries/list-comments.query.ts";
import { settleNotices } from "./modules/inbox/actions/settle-notices.action.ts";
import { notices } from "./modules/inbox/data/tables/notices.table.ts";
import { tellAccess } from "./modules/inbox/jobs/tell-access.job.ts";
import { onCommentTold } from "./modules/inbox/handlers/on-comment-told.handler.ts";
import { onPageTold } from "./modules/inbox/handlers/on-page-told.handler.ts";
import { pageNews } from "./modules/inbox/messages/page-news.message.ts";
import { listInbox } from "./modules/inbox/queries/list-inbox.query.ts";
import { deliver } from "./modules/inbox/services/deliver.service.ts";
import { addFile } from "./modules/pages/actions/add-file.action.ts";
import { askAccess } from "./modules/inbox/actions/ask-access.action.ts";
import { createPage } from "./modules/pages/actions/create-page.action.ts";
import { erasePage } from "./modules/pages/actions/erase-page.action.ts";
import { favoritePage } from "./modules/pages/actions/favorite-page.action.ts";
import { joinPage } from "./modules/pages/actions/join-page.action.ts";
import { movePage } from "./modules/pages/actions/move-page.action.ts";
import { nameVersion } from "./modules/pages/actions/name-version.action.ts";
import { publishPage } from "./modules/pages/actions/publish-page.action.ts";
import { restorePage } from "./modules/pages/actions/restore-page.action.ts";
import { restoreVersion } from "./modules/pages/actions/restore-version.action.ts";
import { sharePage } from "./modules/pages/actions/share-page.action.ts";
import { trashPage } from "./modules/pages/actions/trash-page.action.ts";
import { unpublishPage } from "./modules/pages/actions/unpublish-page.action.ts";
import { updatePage } from "./modules/pages/actions/update-page.action.ts";
import { verifyPage } from "./modules/pages/actions/verify-page.action.ts";
import { visitPage } from "./modules/pages/actions/visit-page.action.ts";
import { writePage } from "./modules/pages/actions/write-page.action.ts";
import { favorites } from "./modules/pages/data/tables/favorites.table.ts";
import { links } from "./modules/pages/data/tables/links.table.ts";
import { shares } from "./modules/pages/data/tables/shares.table.ts";
import { texts } from "./modules/pages/data/tables/texts.table.ts";
import { versions } from "./modules/pages/data/tables/versions.table.ts";
import { pages } from "./modules/pages/data/tables/pages.table.ts";
import { visits } from "./modules/pages/data/tables/visits.table.ts";
import { pageTold } from "./modules/pages/events/page-told.event.ts";
import { pagesApi } from "./modules/pages/index.ts";
import { onSpaceOpened } from "./modules/pages/handlers/on-space-opened.handler.ts";
import { getFile } from "./modules/pages/queries/get-file.query.ts";
import { getPage } from "./modules/pages/queries/get-page.query.ts";
import { getVersion } from "./modules/pages/queries/get-version.query.ts";
import { listVersions } from "./modules/pages/queries/list-versions.query.ts";
import { pageTree } from "./modules/pages/queries/page-tree.query.ts";
import { readPage } from "./modules/pages/queries/read-page.query.ts";
import { recentPages } from "./modules/pages/queries/recent-pages.query.ts";
import { searchPages } from "./modules/pages/queries/search-pages.query.ts";
import { trashedPages } from "./modules/pages/queries/trashed-pages.query.ts";
import { desk } from "./modules/pages/services/desk.service.ts";
import { pageBody } from "./modules/pages/texts/page-body.ts";
import { listGroups } from "./modules/people/queries/list-groups.query.ts";
import { searchPeople } from "./modules/people/queries/search-people.query.ts";
import { askReading } from "./modules/readings/actions/ask-reading.action.ts";
import { markRead } from "./modules/readings/actions/mark-read.action.ts";
import { remindReaders } from "./modules/readings/actions/remind-readers.action.ts";
import { stopReading } from "./modules/readings/actions/stop-reading.action.ts";
import { readings } from "./modules/readings/data/tables/readings.table.ts";
import { receipts } from "./modules/readings/data/tables/receipts.table.ts";
import { readingsApi } from "./modules/readings/index.ts";
import { readingAsked } from "./modules/readings/messages/reading-asked.message.ts";
import { listReadings } from "./modules/readings/queries/list-readings.query.ts";
import { audience } from "./modules/readings/services/audience.service.ts";
import { createSpace } from "./modules/spaces/actions/create-space.action.ts";
import { deleteSpace } from "./modules/spaces/actions/delete-space.action.ts";
import { setAccess } from "./modules/spaces/actions/set-access.action.ts";
import { updateSpace } from "./modules/spaces/actions/update-space.action.ts";
import { grants } from "./modules/spaces/data/tables/grants.table.ts";
import { spaceOpened } from "./modules/spaces/events/space-opened.event.ts";
import { spaces } from "./modules/spaces/data/tables/spaces.table.ts";
import { spacesApi } from "./modules/spaces/index.ts";
import { spacePolicy } from "./modules/spaces/policies/space.policy.ts";
import { getAccess } from "./modules/spaces/queries/get-access.query.ts";
import { listSpaces } from "./modules/spaces/queries/list-spaces.query.ts";

const definitions = [
  addComment,
  deleteComment,
  editComment,
  settleComment,
  comments,
  commentTold,
  commentPolicy,
  listComments,
  settleNotices,
  notices,
  tellAccess,
  onCommentTold,
  onPageTold,
  pageNews,
  listInbox,
  deliver,
  addFile,
  askAccess,
  createPage,
  erasePage,
  favoritePage,
  joinPage,
  movePage,
  nameVersion,
  publishPage,
  restorePage,
  restoreVersion,
  sharePage,
  trashPage,
  unpublishPage,
  updatePage,
  verifyPage,
  visitPage,
  writePage,
  favorites,
  links,
  shares,
  texts,
  versions,
  pages,
  visits,
  pageTold,
  pageBody,
  onSpaceOpened,
  pagesApi,
  getFile,
  getPage,
  getVersion,
  listVersions,
  pageTree,
  readPage,
  recentPages,
  searchPages,
  trashedPages,
  desk,
  listGroups,
  searchPeople,
  askReading,
  markRead,
  remindReaders,
  stopReading,
  readings,
  receipts,
  readingsApi,
  readingAsked,
  listReadings,
  audience,
  createSpace,
  deleteSpace,
  setAccess,
  updateSpace,
  grants,
  spaces,
  spaceOpened,
  spacesApi,
  spacePolicy,
  getAccess,
  listSpaces,
];

const DIRECTORY = {
  p_ada: { email: "ada@moreau.example", name: "Ada Martin", teams: ["ops"] },
  p_bob: { email: "bob@moreau.example", name: "Bob Garnier", teams: ["support"] },
  p_cy: { email: "cy@moreau.example", name: "Cy Lemaire", teams: ["ops"] },
  p_root: { email: "root@moreau.example", name: "Rose Petit", teams: ["admin"] },
};

/** The company, empty: Ada and Cy are in Operations, Bob in Support, Rose is an admin. */
export function people() {
  const app = testApp({
    app: knowledge,
    definitions,
    people: DIRECTORY,
    teams: { ops: { name: "Operations" }, support: { name: "Support" }, admin: { name: "Admin" } },
  });
  const as = (id: keyof typeof DIRECTORY) => app.as({ member: id });
  return { app, ada: as("p_ada"), bob: as("p_bob"), cy: as("p_cy"), root: as("p_root") };
}

/**
 * Ada's space Operations: her team writes in it, everyone reads it. `page` writes a page there,
 * published unless `draft`.
 */
export async function withSpace(change: { approval?: boolean } = {}) {
  const all = people();
  const space = await all.ada.run(createSpace, { name: "Operations" });
  await all.ada.run(setAccess, { space: space.id, subject: "team:ops", role: "edit" });
  if (change.approval) await all.ada.run(updateSpace, { space: space.id, approval: true });
  const page = async (
    title: string,
    more: { markdown?: string; parent?: string; draft?: boolean; by?: TestApp } = {},
  ) => {
    const { draft = false, by = all.ada, ...rest } = more;
    const made = await by.run(createPage, { title, space: space.id, ...rest });
    return draft ? made : by.run(publishPage, { page: made.id });
  };
  return { ...all, space, page };
}
