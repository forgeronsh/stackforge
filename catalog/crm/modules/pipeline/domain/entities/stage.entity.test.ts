import { expect, test } from "vitest";

import { DEFAULT_STAGES, Stage } from "./stage.entity.ts";

const lead = DEFAULT_STAGES[0]!;
const now = new Date("2027-01-31T09:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);

test("counts whole days in a stage", () => {
  expect(Stage.days(lead, ago(6.9), now)).toBe(6);
  expect(Stage.days(lead, new Date(now.getTime() + 1000), now)).toBe(0);
});

test("a deal is not moving once past the days of its stage", () => {
  const limit = Stage.stalledBefore(lead, now);
  expect(ago(14.9) <= limit).toBe(false);
  expect(ago(15) <= limit).toBe(true);
});

test("the default pipeline is valid and ends with won and lost", () => {
  for (const stage of DEFAULT_STAGES) expect(Stage.create(stage)).toEqual(stage);
  expect(DEFAULT_STAGES.map((s) => s.end).filter(Boolean)).toEqual(["won", "lost"]);
});
