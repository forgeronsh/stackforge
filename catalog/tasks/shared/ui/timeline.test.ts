import { expect, test } from "vitest";

import { bar, months, place } from "./timeline.ts";

const dated = { startDate: "2027-01-15", targetDate: "2027-09-30" };

test("covers whole months, from the first date to the last", () => {
  const all = months([dated], "2027-03-10");
  expect(all[0]).toBe("2027-01-01");
  expect(all.at(-1)).toBe("2027-10-01");
});

test("covers six months when there is little to show", () => {
  expect(months([], "2026-11-20")).toEqual([
    "2026-11-01",
    "2026-12-01",
    "2027-01-01",
    "2027-02-01",
    "2027-03-01",
    "2027-04-01",
    "2027-05-01",
  ]);
});

test("places a bar between its dates", () => {
  const all = ["2027-01-01", "2027-01-11"];
  expect(place("2027-01-06", all)).toBe(50);
  expect(bar({ startDate: "2027-01-03", targetDate: "2027-01-06" }, all)).toEqual({
    left: 20,
    width: 30,
  });
  expect(bar({ startDate: null, targetDate: "2027-01-06" }, all)).toEqual({ left: 46, width: 4 });
  expect(bar({ startDate: null, targetDate: null }, all)).toBeNull();
});
