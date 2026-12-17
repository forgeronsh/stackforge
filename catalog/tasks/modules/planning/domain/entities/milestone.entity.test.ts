import { expect, test } from "vitest";

import { Milestone } from "./milestone.entity.ts";

test("a milestone has a name and maybe a target date", () => {
  const m = Milestone.create({
    id: "ms_1",
    projectId: "pj_1",
    name: "Opening",
    description: "",
    targetDate: null,
    position: 0,
  });
  expect(Milestone.edit(m, { targetDate: "2027-03-01" }).targetDate).toBe("2027-03-01");
  expect(() => Milestone.edit(m, { name: " " })).toThrow(/too_small|at least/i);
});
