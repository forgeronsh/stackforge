import { expect, test } from "vitest";

import { people, withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { getPage } from "../queries/get-page.query.ts";
import { pageTree } from "../queries/page-tree.query.ts";
import { createPage } from "./create-page.action.ts";
import { sharePage } from "./share-page.action.ts";

test("a private page opens to one person, who does what their role says", async () => {
  const { ada, bob } = people();
  const { id } = await ada.run(createPage, { title: "Notes" });
  await ada.run(sharePage, { page: id, person: "p_bob", role: "comment" });
  const { can, shares } = await bob.run(getPage, { page: id });
  expect(can).toEqual({ comment: true, write: false, govern: false });
  expect(shares).toEqual([]);
  expect(await bob.run(listInbox, {})).toMatchObject([{ kind: "shared", page: { id } }]);
  await ada.run(sharePage, { page: id, person: "p_bob", role: null });
  expect((await bob.run(pageTree, {})).pages).toEqual([]);
  expect(await bob.run(listInbox, {})).toEqual([]);
});

test("someone a page is shared with does not pass it on", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns");
  await ada.run(sharePage, { page: id, person: "p_bob", role: "edit" });
  await expect(
    bob.run(sharePage, { page: id, person: "p_root", role: "read" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
