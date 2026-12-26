import type { Person } from "@stackforge/sdk";
import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { recordPolicy } from "./record.policy.ts";

const manage = recordPolicy.rules["manage"] as (
  who: { person: Person },
  rule: "all" | "managers",
) => boolean;

test("a member only when the settings say everyone", () => {
  const bob = { person: testPerson("p_bob", { levels: ["read", "write"] }) };
  const max = { person: testPerson("p_max", { levels: ["read", "write", "manage"] }) };
  expect([manage(bob, "managers"), manage(bob, "all"), manage(max, "managers")]).toEqual([
    false,
    true,
    true,
  ]);
});
