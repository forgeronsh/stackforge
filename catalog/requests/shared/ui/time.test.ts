import { expect, it } from "vitest";

import { lasts, leftOf, when } from "./time.ts";

const NOW = Date.parse("2026-12-16T10:00:00Z");
const HOUR = 3_600_000;
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

it("says the time left, then by how much it is late", () => {
  expect(leftOf(null, NOW)).toBeNull();
  expect(leftOf(at(49), NOW)).toEqual({ text: "2 days left", tone: "calm" });
  expect(leftOf(at(5), NOW)).toEqual({ text: "5 hours left", tone: "soon" });
  expect(leftOf(at(-2), NOW)).toEqual({ text: "Late", tone: "late" });
  expect(leftOf(at(-50), NOW)).toEqual({ text: "2 days late", tone: "late" });
});

it("says when something happened", () => {
  expect(when(at(0), NOW)).toBe("Just now");
  expect(when(at(-0.5), NOW)).toBe("30 min ago");
  expect(when(at(-240), NOW)).toBe("Dec 6");
  expect(when(at(-24 * 400), NOW)).toBe("Nov 11, 2025");
});

it("says how long something lasts", () => {
  expect(lasts(HOUR / 2)).toBe("an hour");
  expect(lasts(5 * HOUR)).toBe("5 hours");
  expect(lasts(50 * HOUR)).toBe("2 days");
});
