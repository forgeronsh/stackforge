import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { pageTree } from "../queries/page-tree.query.ts";
import { readPage } from "../queries/read-page.query.ts";
import { restorePage } from "./restore-page.action.ts";
import { trashPage } from "./trash-page.action.ts";

test("a page comes back with its text and what left with it", async () => {
  const { ada, page } = await withSpace();
  const procedures = await page("Procedures", { markdown: "All of them." });
  await page("Returns", { parent: procedures.id });
  await ada.run(trashPage, { page: procedures.id });
  await ada.run(restorePage, { page: procedures.id });
  expect((await ada.run(pageTree, {})).pages.map((p) => p.title).sort()).toEqual([
    "Procedures",
    "Returns",
  ]);
  expect(await ada.run(readPage, { page: procedures.id })).toMatchObject({
    markdown: "All of them.\n",
  });
});
