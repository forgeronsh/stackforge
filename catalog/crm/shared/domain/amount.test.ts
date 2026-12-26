import { expect, test } from "vitest";

import { amountText, parseAmount } from "./amount.ts";

test("an amount is read as people type it", () => {
  const typed = { "84000": 84_000, "84,000": 84_000, "84 000": 84_000, "1234,50": 1234.5 };
  for (const [text, amount] of Object.entries(typed)) expect(parseAmount(text)).toBe(amount);
  expect(parseAmount("€1,234.5")).toBe(1234.5);
  expect(parseAmount("1.234.567")).toBe(1_234_567);
  expect(parseAmount("€")).toBe(null);
});

test("what a field shows is read back as the same amount", () => {
  for (const amount of [0, 9.5, 84_000, 1_234_567.89])
    expect(parseAmount(amountText(amount))).toBe(amount);
  expect(amountText(null)).toBe("");
});
