import { expect, test } from "vitest";

import { Step } from "./step.entity.ts";

test("a step is late the day after it was due, unless it is done", () => {
  const step = Step.create({
    id: "st_1",
    journeyId: "jo_1",
    phase: 0,
    title: "Pick a buddy",
    ownerId: null,
    due: "2026-12-21",
    done: false,
    position: 0,
  });
  expect(Step.isLate(step, "2026-12-21")).toBe(false);
  expect(Step.isLate(step, "2026-12-22")).toBe(true);
  expect(Step.isLate({ ...step, done: true }, "2026-12-22")).toBe(false);
});
