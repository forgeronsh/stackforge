import type { Person } from "@stackforge/sdk";
import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { dealPolicy } from "./deal.policy.ts";

const change = dealPolicy.rules["change"] as (
  who: { person: Person },
  subject: { ownerId: string | null; rule: "all" | "owner" },
) => boolean;
const bob = { person: testPerson("p_bob", { levels: ["read", "write"] }) };
const max = { person: testPerson("p_max", { levels: ["read", "write", "manage"] }) };

test("everyone, unless the settings keep a deal to its owner and the managers", () => {
  expect(change(bob, { ownerId: "p_ada", rule: "all" })).toBe(true);
  expect(change(bob, { ownerId: "p_ada", rule: "owner" })).toBe(false);
  expect(change(bob, { ownerId: "p_bob", rule: "owner" })).toBe(true);
  expect(change(bob, { ownerId: null, rule: "owner" })).toBe(true);
  expect(change(max, { ownerId: "p_ada", rule: "owner" })).toBe(true);
});
