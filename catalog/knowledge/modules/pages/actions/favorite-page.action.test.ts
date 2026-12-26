import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { pageTree } from "../queries/page-tree.query.ts";
import { favoritePage } from "./favorite-page.action.ts";

test("everyone has their own favorites", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns");
  const kept = async (who: typeof ada) => (await who.run(pageTree, {})).favorites;
  await bob.run(favoritePage, { page: id, on: true });
  await bob.run(favoritePage, { page: id, on: true });
  expect([await kept(ada), await kept(bob)]).toEqual([[], [id]]);
  await bob.run(favoritePage, { page: id, on: false });
  expect(await kept(bob)).toEqual([]);
});
