import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { createSpace } from "../../spaces/actions/create-space.action.ts";
import { updateSpace } from "../../spaces/actions/update-space.action.ts";
import { pageTree } from "../queries/page-tree.query.ts";
import { movePage } from "./move-page.action.ts";
import { sharePage } from "./share-page.action.ts";

test("a page goes before another one, or under it, never under itself", async () => {
  const { ada, space, page } = await withSpace();
  const [a, b, c] = [await page("A"), await page("B"), await page("C")];
  const order = async () =>
    (await ada.run(pageTree, {})).pages.filter((p) => p.parentId === null).map((p) => p.title);
  await ada.run(movePage, { page: c.id, space: space.id, before: a.id });
  expect(await order()).toEqual(["C", "A", "B"]);
  await ada.run(movePage, { page: a.id, space: space.id, parent: b.id });
  expect(await order()).toEqual(["C", "B"]);
  await expect(
    ada.run(movePage, { page: b.id, space: space.id, parent: a.id }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

test("what is under a page follows it to its new space, which may ask for a yes", async () => {
  const { ada, bob, page } = await withSpace();
  const procedures = await page("Procedures");
  await page("Returns", { parent: procedures.id });
  const other = await bob.run(createSpace, { name: "Company", everyone: "edit" });
  await bob.run(updateSpace, { space: other.id, approval: true });
  await ada.run(movePage, { page: procedures.id, space: other.id });
  const { pages } = await ada.run(pageTree, { space: other.id });
  expect(pages.map((p) => [p.title, p.status, p.requestedBy])).toEqual([
    ["Procedures", "review", "p_ada"],
    ["Returns", "review", "p_ada"],
  ]);
});

test("only one's own pages become private, and they are drafts again", async () => {
  const { ada, cy, page } = await withSpace();
  const { id } = await page("Returns");
  await expect(cy.run(movePage, { page: id, space: null })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(await ada.run(movePage, { page: id, space: null })).toMatchObject({
    spaceId: null,
    status: "draft",
  });
  expect((await cy.run(pageTree, {})).pages).toEqual([]);
});

test("someone a page is only shared with writes it, and leaves it where it is", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns");
  await ada.run(sharePage, { page: id, person: "p_bob", role: "edit" });
  await expect(bob.run(movePage, { page: id, space: null })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
