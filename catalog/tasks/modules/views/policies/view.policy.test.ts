import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { View, type ViewRow } from "../domain/entities/view.entity.ts";
import { viewPolicy } from "./view.policy.ts";

const who = (id: string, levels: string[] = ["read", "write"]) => {
  const somebody = testPerson(id, { levels });
  return { person: somebody, caller: somebody };
};
const view = View.create({
  id: "vw_1",
  ownerId: "p_ada",
  name: "Mine",
  description: "",
  teamId: null,
  shared: false,
  filter: {},
  display: {},
  archivedAt: null,
});
const { rules } = viewPolicy;

test("the owner edits a view; an admin edits it once shared", () => {
  expect(rules.edit!(who("p_ada"), view)).toBe(true);
  expect(rules.edit!(who("p_bob", ["admin"]), view)).toBe(false);
  expect(rules.edit!(who("p_bob", ["admin"]), View.edit(view, { shared: true }))).toBe(true);
  expect(rules.edit!(who("p_bob"), View.edit(view, { shared: true }))).toBe(false);
});
