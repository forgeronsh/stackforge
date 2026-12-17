import { expect, test } from "vitest";

import { CycleSnapshot, cycleSuccess } from "./cycle-snapshot.entity.ts";

test("success: done in full, started for a quarter (Linear's example gives 60 %)", () => {
  expect(cycleSuccess({ scope: 10, started: 4, completed: 5 })).toBe(60);
  expect(cycleSuccess({ scope: 0, started: 0, completed: 0 })).toBe(0);
});

test("a snapshot is one cycle on one day", () => {
  const s = CycleSnapshot.create({
    id: "cy_1:2027-01-04",
    cycleId: "cy_1",
    day: "2027-01-04",
    unit: "points",
    scope: 13,
    started: 5,
    completed: 3,
  });
  expect(s.unit).toBe("points");
  expect(() => CycleSnapshot.create({ ...s, scope: -1 })).toThrow(
    /greater than or equal|too_small/,
  );
});
