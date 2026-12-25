import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getSetup } from "../queries/get-setup.query.ts";
import { setTarget } from "./set-target.action.ts";

test("a target holds for the next quarters, until another one", async () => {
  const app = mount();
  const targets = async () => (await app.run(getSetup, {})).targets;
  expect(await targets()).toEqual([
    { id: "2027-Q1", amount: null },
    { id: "2027-Q2", amount: null },
  ]);
  await app.run(setTarget, { quarter: "2027-Q1", amount: 60000 });
  expect((await targets()).map((t) => t.amount)).toEqual([60000, 60000]);
  await app.run(setTarget, { quarter: "2027-Q2", amount: null });
  expect((await targets()).map((t) => t.amount)).toEqual([60000, null]);
});
