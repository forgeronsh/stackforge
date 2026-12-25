import { expect, test } from "vitest";

import { people } from "../../../test-app.ts";
import { listSpaces } from "../queries/list-spaces.query.ts";
import { createSpace } from "./create-space.action.ts";

test("a space opens to everyone, or to nobody until access is given", async () => {
  const { ada, bob } = people();
  await ada.run(createSpace, { name: "Company" });
  await ada.run(createSpace, { name: "Board", everyone: null });
  const seen = async (who: typeof ada) =>
    (await who.run(listSpaces, {})).map((s) => [s.space.name, s.role]);
  expect(await seen(ada)).toEqual([
    ["Board", "owner"],
    ["Company", "owner"],
  ]);
  expect(await seen(bob)).toEqual([["Company", "read"]]);
});

test("an admin sees that a closed space exists, with no role in it", async () => {
  const { bob, root } = people();
  await bob.run(createSpace, { name: "Board", everyone: null });
  expect(await root.run(listSpaces, {})).toMatchObject([{ space: { name: "Board" }, role: null }]);
});
