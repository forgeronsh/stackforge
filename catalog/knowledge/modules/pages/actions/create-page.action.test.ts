import { expect, test } from "vitest";

import { people, withSpace } from "../../../test-app.ts";
import { getPage } from "../queries/get-page.query.ts";
import { pageTree } from "../queries/page-tree.query.ts";
import { readPage } from "../queries/read-page.query.ts";
import { createPage } from "./create-page.action.ts";

test("a page starts as a draft: only those who write in its space see it", async () => {
  const { bob, cy, page } = await withSpace();
  const { id, status } = await page("Returns", { draft: true, markdown: "Scan the **label**." });
  expect(status).toBe("draft");
  expect(await cy.run(readPage, { page: id })).toMatchObject({
    title: "Returns",
    markdown: "Scan the **label**.\n",
    revision: 1,
  });
  await expect(bob.run(readPage, { page: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("a reader of a space does not write in it", async () => {
  const { bob, space } = await withSpace();
  await expect(bob.run(createPage, { title: "Mine", space: space.id })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});

test("a private page is for its author alone, an admin included", async () => {
  const { ada, root } = people();
  const mine = await ada.run(createPage, { title: "Notes" });
  const under = await ada.run(createPage, { title: "Day 1", parent: mine.id });
  expect(under).toMatchObject({ spaceId: null, parentId: mine.id });
  expect((await root.run(pageTree, {})).pages).toEqual([]);
});

test("pages stand in the order they came, and know who names them", async () => {
  const { ada, page } = await withSpace();
  const returns = await page("Returns");
  const opening = await page("Opening", { markdown: `See [Returns](page:${returns.id}).` });
  await page("Gate 3", { parent: opening.id });
  const { pages } = await ada.run(pageTree, {});
  const tops = pages.filter((p) => p.parentId === null).map((p) => p.title);
  expect(tops).toEqual(["Returns", "Opening"]);
  expect((await ada.run(getPage, { page: returns.id })).namedBy).toEqual([
    { id: opening.id, title: "Opening" },
  ]);
});
