import { expect, test } from "vitest";

import { bob, mount } from "../../../test-app.ts";
import { getLists } from "../queries/get-lists.query.ts";
import { saveView } from "./save-view.action.ts";

test("a view is its owner's, until it is shared", async () => {
  const app = mount();
  const input = {
    page: "deals" as const,
    name: "Mine",
    filters: [{ field: "owner" as const, value: "p_ada" }],
  };
  const view = await app.run(saveView, input);
  const seen = async () => (await app.as(bob).run(getLists, {})).views.length;
  expect(await seen()).toBe(0);
  await app.run(saveView, { ...input, viewId: view.id, shared: true });
  expect(await seen()).toBe(1);
  await expect(app.as(bob).run(saveView, { ...input, viewId: view.id })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
