import { expect, test } from "vitest";

import { SavedView } from "./saved-view.entity.ts";

test("a view keeps filters that its page knows how to read", () => {
  const view = {
    id: "vw_1",
    page: "deals" as const,
    name: "Hugo",
    filters: [{ field: "owner" as const, value: "p_hugo" }],
    layout: "board" as const,
    ownerId: "p_ada",
    shared: false,
  };
  expect(SavedView.create(view)).toEqual(view);
  expect(() =>
    SavedView.create({ ...view, filters: [{ field: "colour" as "owner", value: "red" }] }),
  ).toThrow(/filters/);
});
