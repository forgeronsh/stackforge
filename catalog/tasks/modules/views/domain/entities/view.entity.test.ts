import { expect, test } from "vitest";

import { View } from "./view.entity.ts";

const view = View.create({
  id: "vw_1",
  ownerId: "p_ada",
  name: "Urgent and mine",
  description: "",
  teamId: "tm_ops",
  shared: false,
  filter: { priorities: [1], assigneeIds: ["me"] },
  display: {},
  archivedAt: null,
});

test("a private view is its owner's; a shared one reaches its team", () => {
  expect(View.visibleTo(view, "p_ada", [])).toBe(true);
  expect(View.visibleTo(view, "p_bob", ["p_bob"])).toBe(false);
  const shared = View.edit(view, { shared: true });
  expect(View.visibleTo(shared, "p_bob", ["p_bob"])).toBe(true);
  expect(View.visibleTo(shared, "p_eve", ["p_bob"])).toBe(false);
  expect(View.visibleTo(View.edit(shared, { teamId: null }), "p_eve", null)).toBe(true);
});

test("an edit keeps what it does not name; an archived view is frozen", () => {
  const renamed = View.edit(view, { name: "Fire", description: undefined });
  expect(renamed).toMatchObject({ name: "Fire", filter: { priorities: [1] } });
  expect(renamed.display.groupBy).toBe("status");
  const gone = View.archive(view, new Date("2027-01-01T00:00:00Z"));
  expect(() => View.edit(gone, { name: "Back" })).toThrow(/Restore the view/);
});
