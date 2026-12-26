import { expect, test } from "vitest";

import {
  dayIn,
  daysBetween,
  firstDay,
  monthsOf,
  monthStart,
  nextQuarter,
  plusDays,
  quarterOf,
} from "./day.ts";

test("the day is the one of the person", () => {
  const late = new Date("2026-12-31T23:30:00Z");
  expect(dayIn(late, "Europe/Paris")).toBe("2027-01-01");
  expect(dayIn(late, "America/New_York")).toBe("2026-12-31");
});

test("counts days, months and quarters across the year", () => {
  expect(plusDays("2026-12-30", 3)).toBe("2027-01-02");
  expect(daysBetween("2027-01-02", "2026-12-30")).toBe(-3);
  expect(monthStart("2026-12-17", 1)).toBe("2027-01-01");
  expect(monthStart("2027-01-31", -1)).toBe("2026-12-01");
  expect(quarterOf("2026-12-17")).toBe("2026-Q4");
  expect(nextQuarter("2026-Q4")).toBe("2027-Q1");
  expect(monthsOf("2026-Q4")).toEqual(["2026-10", "2026-11", "2026-12"]);
  expect(monthsOf("2026")).toHaveLength(12);
  expect([firstDay("2026-Q4"), firstDay("2026"), firstDay("2026-05")]).toEqual([
    "2026-10-01",
    "2026-01-01",
    "2026-05-01",
  ]);
});
