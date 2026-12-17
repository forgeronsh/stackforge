import { expect, test } from "vitest";

import { Estimate } from "./estimate.vo.ts";

test("an estimate fits the scale of the team", () => {
  expect(Estimate.fits(5, "fibonacci", false)).toBe(true);
  expect(Estimate.fits(4, "fibonacci", false)).toBe(false);
  expect(Estimate.fits(16, "exponential", false)).toBe(true);
  expect(Estimate.fits(0, "linear", false)).toBe(false);
  expect(Estimate.fits(0, "linear", true)).toBe(true);
  expect(Estimate.fits(0, "none", true)).toBe(false);
});
