import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listSpaces } from "../queries/list-spaces.query.ts";
import { updateSpace } from "./update-space.action.ts";

test("its owner sets a space up; someone who writes in it does not", async () => {
  const { ada, cy, root, space } = await withSpace();
  const change = { space: space.id, verifyMonths: 3 };
  expect(await ada.run(updateSpace, change)).toMatchObject({ verifyMonths: 3, name: "Operations" });
  await expect(cy.run(updateSpace, change)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await root.run(updateSpace, { space: space.id, name: "Ops" })).toMatchObject({
    name: "Ops",
  });
});

test("whoever hands a space over keeps writing in it", async () => {
  const { ada, bob, space } = await withSpace();
  await ada.run(updateSpace, { space: space.id, ownerId: "p_bob" });
  expect(await ada.run(listSpaces, {})).toMatchObject([{ role: "edit" }]);
  expect(await bob.run(listSpaces, {})).toMatchObject([{ role: "owner" }]);
});
