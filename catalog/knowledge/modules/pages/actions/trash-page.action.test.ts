import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { pageTree } from "../queries/page-tree.query.ts";
import { readPage } from "../queries/read-page.query.ts";
import { searchPages } from "../queries/search-pages.query.ts";
import { trashedPages } from "../queries/trashed-pages.query.ts";
import { sharePage } from "./share-page.action.ts";
import { trashPage } from "./trash-page.action.ts";

test("a page leaves with what is under it, and the trash shows it once", async () => {
  const { ada, page } = await withSpace();
  const procedures = await page("Procedures");
  const returns = await page("Returns", { parent: procedures.id });
  await ada.run(trashPage, { page: procedures.id });
  expect((await ada.run(pageTree, {})).pages).toEqual([]);
  expect(await ada.run(searchPages, { text: "Returns" })).toEqual([]);
  await expect(ada.run(readPage, { page: returns.id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(await ada.run(trashedPages, {})).toMatchObject([
    { title: "Procedures", under: 1, deletedBy: "p_ada" },
  ]);
});

test("a reader deletes nothing, and neither does someone a page is shared with", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns");
  await expect(bob.run(trashPage, { page: id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await ada.run(sharePage, { page: id, person: "p_bob", role: "edit" });
  await expect(bob.run(trashPage, { page: id })).rejects.toMatchObject({ code: "FORBIDDEN" });
});
