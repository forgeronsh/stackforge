import { expect, test } from "vitest";

import { ago, calendarDay, dayName } from "./dates.ts";

const now = new Date(2026, 11, 25, 15, 0);

test("the closer, the finer", () => {
  expect(ago(new Date(2026, 11, 25, 14, 59, 40), now)).toBe("Just now");
  expect(ago(new Date(2026, 11, 25, 14, 48), now)).toBe("12 min ago");
  expect(ago(new Date(2026, 11, 25, 9, 40), now)).toBe("09:40");
  expect(ago(new Date(2026, 11, 24, 23, 0), now)).toBe("Yesterday");
  expect(ago(new Date(2026, 11, 12), now)).toBe("Dec 12");
  expect(ago(new Date(2025, 11, 12), now)).toBe("Dec 12, 2025");
});

test("days have a name", () => {
  expect(dayName(new Date(2026, 11, 25, 1), now)).toBe("Today");
  expect(calendarDay("2027-01-20", now)).toBe("Jan 20, 2027");
});
