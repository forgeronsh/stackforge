import type { Person } from "@stackforge/sdk";
import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { View, type ViewRow } from "../domain/entities/view.entity.ts";
import { viewPolicy } from "./view.policy.ts";

const who = (id: string, levels: string[] = ["read", "write"]): { person: Person } => ({
  person: testPerson(id, { levels }),
});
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
const rules = viewPolicy.rules as Record<string, (w: { person: Person }, v: ViewRow) => boolean>;

test("the owner edits a view; an admin edits it once shared", () => {
  expect(rules.edit!(who("p_ada"), view)).toBe(true);
  expect(rules.edit!(who("p_bob", ["admin"]), view)).toBe(false);
  expect(rules.edit!(who("p_bob", ["admin"]), View.edit(view, { shared: true }))).toBe(true);
  expect(rules.edit!(who("p_bob"), View.edit(view, { shared: true }))).toBe(false);
});
