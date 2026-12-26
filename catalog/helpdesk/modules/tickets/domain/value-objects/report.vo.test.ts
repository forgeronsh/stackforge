import { expect, test } from "vitest";

import { reportOf, type Facts } from "./report.vo.ts";

const day = (n: number, hour = 10) => new Date(Date.UTC(2027, 0, n, hour));
const facts: Facts = {
  opened: [day(1), day(8), day(9), day(9)],
  solved: [day(9)],
  answers: [
    { at: day(8), waited: 30, onTime: true, first: true },
    { at: day(9), waited: 90, onTime: false, first: true },
    { at: day(9), waited: 500, onTime: true, first: false },
    { at: day(9), waited: null, onTime: null, first: false },
  ],
};

test("a period is counted day by day, beside the one before", () => {
  const report = reportOf(facts, day(11, 0), 7);
  expect(report.now).toMatchObject({ opened: 3, solved: 1, firstReply: 60 });
  expect(report.now.onTime).toBeCloseTo(66.7, 1);
  expect(report.before).toEqual({ opened: 1, solved: 0, firstReply: null, onTime: null });
  expect(report.days).toHaveLength(7);
  expect(report.days[5]?.now).toMatchObject({ opened: 2, firstReply: 90 });
});
