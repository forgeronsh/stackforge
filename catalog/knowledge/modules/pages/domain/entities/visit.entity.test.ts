import { expect, test } from "vitest";

import { Visit, monthOf } from "./visit.entity.ts";

test("opening a page twice in a row is one reading", () => {
  const first = new Date("2027-01-01T09:00:00Z");
  const visit = Visit.create({
    id: "pg_1:p_ada:2027-01",
    pageId: "pg_1",
    personId: "p_ada",
    month: monthOf(first),
    times: 1,
    lastAt: first,
  });
  const soon = new Date("2027-01-01T09:05:00Z");
  expect(Visit.again(visit, soon)).toMatchObject({ times: 1, lastAt: soon });
  expect(Visit.again(visit, new Date("2027-01-01T11:00:00Z")).times).toBe(2);
});
