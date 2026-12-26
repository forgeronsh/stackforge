import { expect, test } from "vitest";

import { Reading } from "./reading.entity.ts";

test("a reading is late the day after its date", () => {
  const reading = Reading.create({
    id: "rd_1",
    pageId: "pg_1",
    subject: "everyone",
    askedBy: "p_ada",
    askedAt: new Date("2027-01-01"),
    dueOn: "2027-01-20",
  });
  expect(Reading.isLate(reading, new Date("2027-01-20T22:00:00Z"))).toBe(false);
  expect(Reading.isLate(reading, new Date("2027-01-21T01:00:00Z"))).toBe(true);
  expect(Reading.isLate({ ...reading, dueOn: null }, new Date("2030-01-01"))).toBe(false);
});
