import { expect, test } from "vitest";

import {
  addMonths,
  dayOf,
  daysBetween,
  easter,
  gap,
  holidaysOf,
  isOff,
  lastOfMonth,
  workedDays,
} from "./days.ts";

test("a day follows the zone of the company, not the server's", () => {
  const late = new Date("2026-12-31T23:30:00Z");
  expect(dayOf(late)).toBe("2027-01-01");
  expect(dayOf(late, "America/New_York")).toBe("2026-12-31");
});

test("spans count both ends, and none backwards", () => {
  expect(daysBetween("2026-12-30", "2027-01-02")).toHaveLength(4);
  expect(daysBetween("2027-01-02", "2026-12-30")).toEqual([]);
  expect(gap("2026-10-24", "2026-10-26")).toBe(2);
  expect(lastOfMonth("2028-02")).toBe("2028-02-29");
  expect(addMonths("2027-01", -1)).toBe("2026-12");
});

test("Easter and what hangs on it", () => {
  expect([2024, 2026, 2027, 2038].map(easter)).toEqual([
    "2024-03-31",
    "2026-04-05",
    "2027-03-28",
    "2038-04-25",
  ]);
  expect(holidaysOf(2026)["2026-05-14"]).toBe("Ascension Day");
  expect(holidaysOf(2026)["2026-05-25"]).toBe("Whit Monday");
});

test("Alsace and Moselle have two more", () => {
  expect(isOff("2026-04-03")).toBe(false);
  expect(isOff("2026-04-03", "alsace")).toBe(true);
  expect(Object.keys(holidaysOf(2026, "alsace"))).toHaveLength(13);
});

test("the week of Christmas costs four days", () => {
  expect(workedDays("2026-12-21", "2026-12-27")).toEqual([
    "2026-12-21",
    "2026-12-22",
    "2026-12-23",
    "2026-12-24",
  ]);
});
