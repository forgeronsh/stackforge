import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { pageTree } from "../queries/page-tree.query.ts";
import { publishPage } from "./publish-page.action.ts";
import { unpublishPage } from "./unpublish-page.action.ts";
import { verifyPage } from "./verify-page.action.ts";

test("a page that is a draft again leaves its readers, and nobody vouches for it", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns");
  await ada.run(verifyPage, { page: id });
  expect(await ada.run(unpublishPage, { page: id })).toMatchObject({
    status: "draft",
    verifiedUntil: null,
  });
  expect((await bob.run(pageTree, {})).pages).toEqual([]);
});

test("a page sent back tells who asked, with the reason", async () => {
  const { ada, cy, page } = await withSpace({ approval: true });
  const { id } = await page("Returns", { draft: true, by: cy });
  await cy.run(publishPage, { page: id });
  await ada.run(unpublishPage, { page: id, note: "The hours are missing." });
  expect(await cy.run(listInbox, {})).toMatchObject([
    { kind: "returned", text: "The hours are missing." },
  ]);
});
