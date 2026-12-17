import { expect, test } from "vitest";

import { ZonedDay } from "./zoned-day.vo.ts";

test("days and midnights in a time zone, summer time included", () => {
  expect(ZonedDay.of("", new Date("2027-01-03T23:30:00Z"), "Europe/Paris")).toBe("2027-01-04");
  expect(ZonedDay.midnight("2027-01-04", "Europe/Paris").toISOString()).toBe(
    "2027-01-03T23:00:00.000Z",
  );
  expect(ZonedDay.midnight("2027-07-05", "Europe/Paris").toISOString()).toBe(
    "2027-07-04T22:00:00.000Z",
  );
  expect(ZonedDay.midnight("2027-01-04", "America/New_York").toISOString()).toBe(
    "2027-01-04T05:00:00.000Z",
  );
  expect(ZonedDay.plusDays("2027-01-30", 3)).toBe("2027-02-02");
  expect(ZonedDay.weekday("2027-01-04")).toBe(1);
  expect(ZonedDay.weekday("2027-01-10")).toBe(7);
});
