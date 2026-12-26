import { expect, test } from "vitest";

import { bob, mount } from "../../../test-app.ts";
import { getLists } from "../queries/get-lists.query.ts";
import { removeView } from "./remove-view.action.ts";
import { saveView } from "./save-view.action.ts";

test("its owner deletes a view, a colleague does not", async () => {
  const app = mount();
  const { id: viewId } = await app.run(saveView, {
    page: "people",
    name: "Who decides",
    filters: [],
    shared: true,
  });
  await expect(app.as(bob).run(removeView, { viewId })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await app.run(removeView, { viewId });
  expect((await app.run(getLists, {})).views).toEqual([]);
});
