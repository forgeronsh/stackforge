import { expect, test } from "vitest";

import { Priority } from "./priority.vo.ts";

test("priorities go from 0 (none) to 4 (low), urgent first when sorted", () => {
  expect(Priority.label(1)).toBe("Urgent");
  expect(Priority.label(0)).toBe("No priority");
  expect([0, 4, 1, 2].sort((a, b) => Priority.rank(a) - Priority.rank(b))).toEqual([1, 2, 4, 0]);
  expect(() => Priority.parse(5)).toThrow(/less than or equal|too_big/);
});
