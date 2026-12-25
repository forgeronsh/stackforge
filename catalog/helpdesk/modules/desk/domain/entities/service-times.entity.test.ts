import { expect, test } from "vitest";

import { FIRST_TIMES, ServiceTimes } from "./service-times.entity.ts";

const times = ServiceTimes.create(FIRST_TIMES);

test("each type of customer has its time, counted inside the opening hours", () => {
  // Friday, 17:30 in Paris.
  const friday = new Date("2027-01-08T16:30:00Z");
  expect(ServiceTimes.due(times, "key", friday)).toEqual(new Date("2027-01-11T08:30:00Z"));
  expect(ServiceTimes.due(times, "small", friday)).toEqual(new Date("2027-01-11T16:30:00Z"));
});

test("someone not known yet is answered as a standard customer", () => {
  const monday = new Date("2027-01-11T08:00:00Z");
  expect(ServiceTimes.due(times, null, monday)).toEqual(new Date("2027-01-11T12:00:00Z"));
});
