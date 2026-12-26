import { expect, test } from "vitest";

import { scale } from "./scale.ts";

test("an axis ends on a round figure above the highest bar", () => {
  expect(scale(18_000)).toEqual([24_000, 16_000, 8_000, 0]);
  expect(scale(60_000)).toEqual([60_000, 40_000, 20_000, 0]);
  expect(scale(0).at(-1)).toBe(0);
  for (const most of [1, 7, 99, 1234, 876_543]) expect(scale(most)[0]).toBeGreaterThanOrEqual(most);
});
