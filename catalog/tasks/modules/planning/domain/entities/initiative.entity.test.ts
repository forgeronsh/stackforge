import { expect, test } from "vitest";

import { Initiative } from "./initiative.entity.ts";

test("an initiative changes until archived", () => {
  const i = Initiative.create({
    id: "in_1",
    name: "Open the Lyon depot",
    description: "",
    ownerId: null,
    status: "planned",
    targetDate: null,
    archivedAt: null,
  });
  expect(Initiative.edit(i, { status: "active" }).status).toBe("active");
  const archived = Initiative.archive(i, new Date("2027-01-01T00:00:00Z"));
  expect(() => Initiative.edit(archived, { name: "X" })).toThrow(/Restore/);
});
