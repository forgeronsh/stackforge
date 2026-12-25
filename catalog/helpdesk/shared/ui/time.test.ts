import { expect, test } from "vitest";

import { groupOf, left, length, moment, since, snoozes, stamp } from "./time.ts";

// Wednesday January 6, 2027, 10:00 where the test runs.
const now = new Date(2027, 0, 6, 10);
const on = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute);

test("lengths read as a person says them", () => {
  expect([5, 60, 65, 47 * 60, 72 * 60].map(length)).toEqual([
    "5 min",
    "1 h",
    "1 h 05",
    "47 h",
    "3 days",
  ]);
});

test("the time left is a length today, a moment on another day", () => {
  expect(left(on(6, 9, 48), now)).toEqual({ text: "12 min late", haste: "late" });
  expect(left(on(6, 10, 22), now)).toEqual({ text: "22 min", haste: "soon" });
  expect(left(on(6, 11, 5), now)).toEqual({ text: "1 h 05", haste: "ok" });
  expect(left(on(7, 9), now)).toEqual({ text: "tomorrow 9:00", haste: "ok" });
});

test("the queue is grouped by what is left", () => {
  const groups = [on(6, 9), on(6, 10, 30), on(6, 16), on(8, 9), null].map((d) => groupOf(d, now));
  expect(groups).toEqual(["Late", "Due within the hour", "Later today", "Later", "Answered"]);
});

test("moments and stamps say the day only when it is another one", () => {
  expect(moment(on(6, 14), now)).toBe("14:00");
  expect(moment(on(11, 9), now)).toBe("Mon 9:00");
  expect(moment(on(20, 9), now)).toBe("Jan 20, 9:00");
  expect(stamp(on(6, 9, 12), now)).toBe("9:12");
  expect(stamp(on(5, 9, 12), now)).toBe("Yesterday 9:12");
  expect(stamp(on(2, 9, 12), now)).toBe("Jan 2, 9:12");
  expect(since(new Date(2026, 11, 9), now)).toBe("Dec 9, 2026");
  expect(since(on(5, 9), now)).toBe("Yesterday");
});

test("a ticket comes back at a moment to come, never twice the same", () => {
  expect(snoozes(now).map((s) => `${s.label} ${s.hint}`)).toEqual([
    "This afternoon 14:00",
    "Tomorrow Thu 9:00",
    "Next week Mon 9:00",
  ]);
  // Sunday evening: this afternoon is over, and tomorrow is Monday.
  expect(snoozes(on(10, 20)).map((s) => s.label)).toEqual(["Tomorrow"]);
});
