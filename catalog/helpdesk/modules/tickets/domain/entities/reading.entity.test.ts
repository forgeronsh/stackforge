import { expect, test } from "vitest";

import { Reading, readingId } from "./reading.entity.ts";

test("a ticket is unread again when the customer writes after the last look", () => {
  const at = new Date("2027-01-04T09:00:00Z");
  const reading = { id: readingId("tk_1", "p_ada"), ticketId: "tk_1", personId: "p_ada", at };
  expect(Reading.behind(reading, new Date(at.getTime() + 1))).toBe(true);
  expect(Reading.behind(reading, at)).toBe(false);
  expect(Reading.behind(reading, null)).toBe(false);
});
