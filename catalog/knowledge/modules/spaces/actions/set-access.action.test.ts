import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { pageTree } from "../../pages/queries/page-tree.query.ts";
import { getAccess } from "../queries/get-access.query.ts";
import { setAccess } from "./set-access.action.ts";

test("a closed space and its pages do not exist for the others", async () => {
  const { ada, bob, cy, root, space, page } = await withSpace();
  await page("Returns");
  const seen = async (who: typeof ada) => (await who.run(pageTree, {})).pages.map((p) => p.title);
  expect(await seen(bob)).toEqual(["Returns"]);
  await ada.run(setAccess, { space: space.id, subject: "everyone", role: null });
  expect([await seen(bob), await seen(cy), await seen(root)]).toEqual([[], ["Returns"], []]);
  await expect(bob.run(getAccess, { space: space.id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

test("a person or a team gets one role, and only the owner gives it", async () => {
  const { ada, cy, space } = await withSpace();
  await ada.run(setAccess, { space: space.id, subject: "p_bob", role: "read" });
  const lines = await ada.run(setAccess, { space: space.id, subject: "p_bob", role: "comment" });
  expect(Object.fromEntries(lines.map((l) => [l.subject, l.role]))).toEqual({
    everyone: "read",
    "team:ops": "edit",
    p_bob: "comment",
  });
  await expect(
    cy.run(setAccess, { space: space.id, subject: "p_bob", role: "edit" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
