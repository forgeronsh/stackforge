import { expect, test } from "vitest";

import { Recurrence } from "./recurrence.entity.ts";

const monthly = Recurrence.create({
  id: "rc_1",
  teamId: "tm_ops",
  fields: { title: "Check the fire extinguishers" },
  every: { unit: "month", interval: 1 },
  startsOn: "2027-01-31",
  hour: 9,
  creatorId: "p_ada",
  nextAt: new Date("2027-01-31T08:00:00Z"),
  filed: 0,
  lastIssueId: null,
  pausedAt: null,
});

test("a monthly issue on the 31st comes on the last day of shorter months, at 9 in Paris", () => {
  const paris = "Europe/Paris";
  expect(Recurrence.nextAfter(monthly, new Date("2027-01-01T00:00:00Z"), paris)).toEqual(
    new Date("2027-01-31T08:00:00Z"),
  );
  expect(Recurrence.nextAfter(monthly, new Date("2027-01-31T08:00:00Z"), paris)).toEqual(
    new Date("2027-02-28T08:00:00Z"),
  );
  // Summer time: 9 in Paris is 7 UTC.
  expect(Recurrence.nextAfter(monthly, new Date("2027-04-01T00:00:00Z"), paris)).toEqual(
    new Date("2027-04-30T07:00:00Z"),
  );
});

test("filing one moves to the next time; missed times are skipped; pausing keeps the count", () => {
  const filed = Recurrence.filedOne(monthly, "is_1", new Date("2027-06-15T00:00:00Z"), "UTC");
  expect(filed).toMatchObject({
    filed: 1,
    lastIssueId: "is_1",
    nextAt: new Date("2027-06-30T09:00:00Z"),
  });
  const paused = Recurrence.pause(filed, new Date("2027-06-16T00:00:00Z"));
  expect(paused.pausedAt).not.toBeNull();
  const back = Recurrence.resume(paused, new Date("2027-09-02T00:00:00Z"), "UTC");
  expect(back).toMatchObject({
    pausedAt: null,
    filed: 1,
    nextAt: new Date("2027-09-30T09:00:00Z"),
  });
  const weekly = Recurrence.create({
    ...monthly,
    every: { unit: "week", interval: 2 },
    startsOn: "2027-01-04",
  });
  expect(Recurrence.nextAfter(weekly, new Date("2027-01-05T00:00:00Z"), "UTC")).toEqual(
    new Date("2027-01-18T09:00:00Z"),
  );
});
