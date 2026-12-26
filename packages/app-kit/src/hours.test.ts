import { expect, test } from "vitest";

import {
  addWorking,
  isOpen,
  nextOpening,
  openingHours,
  workingBetween,
  workingDuration,
} from "./hours.ts";

const day = [{ from: "09:00", to: "18:00" }];
const office = openingHours.parse({
  timeZone: "Europe/Paris",
  week: { mon: day, tue: day, wed: day, thu: day, fri: day },
  closed: ["2026-12-25"],
});
/** A moment in Paris, in winter unless the offset says otherwise. */
const at = (local: string, offset = "+01:00") => new Date(`${local}:00${offset}`);

test("hours stop at closing time and go on at the next opening", () => {
  expect(addWorking(at("2026-12-14T10:00"), "4 hours", office)).toEqual(at("2026-12-14T14:00"));
  // Friday 16:00: two hours that day, two on Monday.
  expect(addWorking(at("2026-12-18T16:00"), "4 hours", office)).toEqual(at("2026-12-21T11:00"));
  expect(addWorking(at("2026-12-18T16:00"), 30, office)).toEqual(at("2026-12-18T16:30"));
});

test("a length that ends at closing time is due that day, not the next one", () => {
  expect(addWorking(at("2026-12-14T16:00"), "2 hours", office)).toEqual(at("2026-12-14T18:00"));
});

test("a message at night or on a closed day counts from the next opening", () => {
  expect(addWorking(at("2026-12-14T22:00"), "1 hour", office)).toEqual(at("2026-12-15T10:00"));
  // Thursday evening, Christmas, then the weekend: Monday.
  expect(nextOpening(at("2026-12-24T19:00"), office)).toEqual(at("2026-12-28T09:00"));
});

test("working days keep the time of day and skip closed ones", () => {
  expect(addWorking(at("2026-12-23T10:30"), "2 working days", office)).toEqual(
    at("2026-12-28T10:30"),
  );
  expect(addWorking(at("2026-12-19T11:00"), "1 working day", office)).toEqual(
    at("2026-12-22T09:00"),
  );
});

test("a working day that closes early is due at its closing time", () => {
  const short = openingHours.parse({
    timeZone: "Europe/Paris",
    week: { thu: day, fri: [{ from: "09:00", to: "12:00" }] },
  });
  expect(addWorking(at("2026-12-17T16:00"), "1 working day", short)).toEqual(
    at("2026-12-18T12:00"),
  );
});

test("a break at noon does not count", () => {
  const shop = openingHours.parse({
    timeZone: "Europe/Paris",
    week: {
      mon: [
        { from: "09:00", to: "12:00" },
        { from: "14:00", to: "18:00" },
      ],
    },
  });
  expect(addWorking(at("2026-12-14T11:00"), "2 hours", shop)).toEqual(at("2026-12-14T15:00"));
  expect(isOpen(at("2026-12-14T13:00"), shop)).toBe(false);
  expect(isOpen(at("2026-12-14T14:00"), shop)).toBe(true);
});

test("the clocks change: 09:00 stays 09:00 in the team's zone", () => {
  // Friday before the change of 2026-03-29 to the Monday after it.
  expect(addWorking(at("2026-03-27T17:00"), "2 hours", office)).toEqual(
    at("2026-03-30T10:00", "+02:00"),
  );
  expect(addWorking(at("2026-03-27T17:00"), "1 working day", office)).toEqual(
    at("2026-03-30T17:00", "+02:00"),
  );
});

test("the working time between two moments, either way", () => {
  const [friday, monday] = [at("2026-12-18T16:00"), at("2026-12-21T11:00")];
  expect(workingBetween(friday, monday, office)).toBe(240);
  expect(workingBetween(monday, friday, office)).toBe(-240);
  expect(workingBetween(at("2026-12-19T10:00"), at("2026-12-20T10:00"), office)).toBe(0);
});

test("no hours means open all the time", () => {
  const from = at("2026-12-25T23:00");
  expect(addWorking(from, "4 hours", null)).toEqual(at("2026-12-26T03:00"));
  expect(addWorking(from, "2 working days", null)).toEqual(at("2026-12-27T23:00"));
  expect(workingBetween(from, at("2026-12-26T00:00"), null)).toBe(60);
  expect(isOpen(from, null)).toBe(true);
});

test("hours that make no sense are refused", () => {
  const parse = (value: object) =>
    openingHours.safeParse({ timeZone: "UTC", week: { mon: day }, ...value }).success;
  expect(parse({})).toBe(true);
  expect(parse({ timeZone: "Mars/Olympus" })).toBe(false);
  expect(parse({ week: { mon: [] } })).toBe(false);
  expect(parse({ week: { mon: [{ from: "18:00", to: "09:00" }] } })).toBe(false);
  expect(parse({ week: { mon: [...day, { from: "17:00", to: "19:00" }] } })).toBe(false);
  expect(parse({ closed: ["25/12/2026"] })).toBe(false);
});

test("a length is written in words", () => {
  expect(workingDuration.safeParse("2 working days").success).toBe(true);
  expect(workingDuration.safeParse("0 hours").success).toBe(false);
  expect(workingDuration.safeParse("2 weeks").success).toBe(false);
});
