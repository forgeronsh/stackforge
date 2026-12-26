import { expect, test } from "vitest";

import { count, csv, day, inDays, nextBirthday, since, span } from "./words.ts";

const today = "2026-12-17";

test("a far day of another year says so", () => {
  expect(day("2026-12-24", today)).toBe("Dec 24");
  expect(day("2027-01-04", today)).toBe("Jan 4");
  expect(day("2027-07-01", today)).toBe("Jul 1, 2027");
  expect(day("2025-09-01", today)).toBe("Sep 1, 2025");
  expect(span("2026-12-24", "2026-12-24", today)).toBe("Thu, Dec 24");
  expect(span("2026-12-28", "2026-12-30", today)).toBe("Dec 28 to Dec 30");
});

test("spans of time read as people say them", () => {
  expect(since("2026-11-16", today)).toBe("1 month");
  expect(since("2018-09-03", today)).toBe("8 years");
  expect([today, "2026-12-18", "2027-01-04", "2026-12-15"].map((d) => inDays(d, today))).toEqual([
    "today",
    "tomorrow",
    "in 18 days",
    "2 days ago",
  ]);
  expect(count(0.5, "day")).toBe("0.5 day");
});

test("a birthday comes back over the new year", () => {
  expect(nextBirthday("01-02", today, 30)).toBe("2027-01-02");
  expect(nextBirthday("12-16", today, 30)).toBeUndefined();
});

test("a spreadsheet never runs what someone typed", () => {
  expect(
    csv([
      ["Name", "Days"],
      ['=1+1;"x"', 2.5],
    ]),
  ).toBe('\uFEFFName;Days\r\n"\'=1+1;""x""";2.5');
});
