import { expect, test } from "vitest";

import { earnedIn, Entry, rttFor } from "./entry.entity.ts";

test("a month earns its part of the days", () => {
  expect(earnedIn("2026-11", "2020-01-01", 2.08)).toBe(2.08);
  expect(earnedIn("2026-11", "2026-11-16", 2.08)).toBe(1.04);
  expect(earnedIn("2026-11", "2026-12-01", 2.08)).toBe(0);
});

test("the RTT of the year follow the first month", () => {
  expect(rttFor(2027, "2020-01-01", 10)).toBe(10);
  expect(rttFor(2027, "2027-07-12", 10)).toBe(5);
  expect(rttFor(2027, "2027-11-01", 10)).toBe(1.5);
});

test("an entry is for a counter", () => {
  const entry = { id: "en_1", personId: "pe_1", days: -2, on: "2027-01-01", reason: "" };
  expect(Entry.create({ ...entry, kind: "rtt" }).days).toBe(-2);
  expect(() => Entry.create({ ...entry, kind: "sick" as "rtt" })).toThrow(/kind/);
});
