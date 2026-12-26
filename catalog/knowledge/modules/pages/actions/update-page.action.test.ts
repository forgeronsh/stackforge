import { expect, test } from "vitest";

import { people, withSpace } from "../../../test-app.ts";
import { searchPages } from "../queries/search-pages.query.ts";
import { createPage } from "./create-page.action.ts";
import { updatePage } from "./update-page.action.ts";

test("a new title is found by the search", async () => {
  const { ada, page } = await withSpace();
  const { id } = await page("Returns");
  await ada.run(updatePage, { page: id, title: "Parcels that come back" });
  expect(await ada.run(searchPages, { text: "parcels" })).toMatchObject([{ page: { id } }]);
});

test("the new owner of a page is someone who writes in its space", async () => {
  const { ada, page } = await withSpace();
  const { id } = await page("Returns");
  expect(await ada.run(updatePage, { page: id, ownerId: "p_cy" })).toMatchObject({
    ownerId: "p_cy",
  });
  await expect(ada.run(updatePage, { page: id, ownerId: "p_bob" })).rejects.toThrow(
    "must be able to edit Operations",
  );
});

test("a private page stays with its author", async () => {
  const { ada } = people();
  const { id } = await ada.run(createPage, { title: "Notes" });
  await expect(ada.run(updatePage, { page: id, ownerId: "p_cy" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

test("a locked page keeps its title until it is unlocked", async () => {
  const { ada, page } = await withSpace();
  const { id } = await page("Returns");
  await ada.run(updatePage, { page: id, locked: true });
  const rename = { page: id, title: "Other" };
  await expect(ada.run(updatePage, rename)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await ada.run(updatePage, { ...rename, locked: false })).toMatchObject({
    title: "Other",
    locked: false,
  });
});
