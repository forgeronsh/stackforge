import { expect, test } from "vitest";

import { Checklist, DEFAULT_CHECKLISTS } from "./checklist.entity.ts";

test("there is a valid checklist for each kind from the start", () => {
  expect(DEFAULT_CHECKLISTS.map((row) => Checklist.create({ ...row }).kind)).toEqual([
    "arrival",
    "departure",
  ]);
});

test("a step is in one of the three parts", () => {
  const [first] = DEFAULT_CHECKLISTS;
  const steps = [{ title: "Lunch", phase: 3, owner: "hr", days: 0 }];
  expect(() => Checklist.create({ ...first!, steps })).toThrow(/phase/);
});
