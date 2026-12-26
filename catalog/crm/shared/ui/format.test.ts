import { expect, test } from "vitest";

import { agoText, dayText, money, monthText, plural, quarterText } from "./format.ts";

const today = "2026-12-17";

test("amounts have no cents", () => {
  expect(money(84000, "EUR")).toBe("€84,000");
});

test("days near today are said in words", () => {
  expect(["2026-12-17", "2026-12-18", "2026-12-16"].map((d) => dayText(d, today))).toEqual([
    "Today",
    "Tomorrow",
    "Yesterday",
  ]);
  expect(dayText("2027-01-15", today)).toBe("Jan 15");
  expect(dayText("2027-12-15", today)).toBe("Dec 15, 2027");
  expect(dayText("2025-11-02", today)).toBe("Nov 2, 2025");
  expect(dayText(null, today)).toBe("No date");
});

test("the last exchange is said as people would", () => {
  const ago = (day: string) => agoText(`${day}T12:00:00Z`, today);
  expect(["2026-12-17", "2026-12-13", "2026-11-26", "2026-08-01"].map(ago)).toEqual([
    "Today",
    "4 days ago",
    "3 weeks ago",
    "5 months ago",
  ]);
  expect(agoText(null, today)).toBe("Never");
});

test("months, quarters and counts", () => {
  expect([monthText("2026-10"), quarterText("2026-Q4")]).toEqual(["Oct", "Q4 2026"]);
  expect([plural(1, "deal"), plural(1200, "company", "companies")]).toEqual([
    "1 deal",
    "1,200 companies",
  ]);
});
