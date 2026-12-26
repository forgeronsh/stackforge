import { expect, test } from "vitest";

import { DEFAULT_RULES, Rules } from "./rules.entity.ts";

test("the defaults are valid rules, and count nothing before HR says so", () => {
  expect(Rules.create(DEFAULT_RULES).counting).toBe(false);
  expect(() => Rules.create({ ...DEFAULT_RULES, paidPerMonth: 20 })).toThrow(/paidPerMonth/);
});
