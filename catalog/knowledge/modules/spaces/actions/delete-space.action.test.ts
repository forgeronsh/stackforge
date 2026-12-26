import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { erasePage } from "../../pages/actions/erase-page.action.ts";
import { trashPage } from "../../pages/actions/trash-page.action.ts";
import { listSpaces } from "../queries/list-spaces.query.ts";
import { deleteSpace } from "./delete-space.action.ts";

test("a space goes once it holds nothing, not even in the trash", async () => {
  const { ada, cy, space, page } = await withSpace();
  const { id } = await page("Returns");
  const remove = () => ada.run(deleteSpace, { space: space.id });
  await expect(remove()).rejects.toMatchObject({ code: "CONFLICT" });
  await ada.run(trashPage, { page: id });
  await expect(remove()).rejects.toMatchObject({ code: "CONFLICT" });
  await ada.run(erasePage, { page: id });
  await expect(cy.run(deleteSpace, { space: space.id })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await remove();
  expect(await ada.run(listSpaces, {})).toEqual([]);
});
