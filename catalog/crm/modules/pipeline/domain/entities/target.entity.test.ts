import { expect, test } from "vitest";

import { Target, targetOf } from "./target.entity.ts";

test("a target holds until the next one", () => {
  const set = [
    { id: "2027-Q2", amount: 90000 },
    { id: "2026-Q3", amount: 60000 },
  ];
  expect(targetOf(set, "2026-Q2")).toBeNull();
  expect(targetOf(set, "2026-Q4")).toBe(60000);
  expect(targetOf(set, "2027-Q2")).toBe(90000);
  expect(targetOf([...set, { id: "2027-Q3", amount: 0 }], "2027-Q4")).toBeNull();
});

test("refuses what is not a quarter", () => {
  expect(() => Target.create({ id: "2026-Q5", amount: 1 })).toThrow(/id/);
});
