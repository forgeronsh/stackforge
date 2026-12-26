import { expect, test } from "vitest";

import { Team } from "./team.entity.ts";

test("a minimum is a whole number of people, or none", () => {
  const team = { id: "te_1", name: " Operations ", position: 0 };
  expect(Team.create({ ...team, minimum: null }).name).toBe("Operations");
  expect(() => Team.create({ ...team, minimum: 0 })).toThrow(/minimum/);
});
