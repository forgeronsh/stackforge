import { expect, test } from "vitest";

import { firstSetup, Setup, spanOf } from "./setup.entity.ts";

test("starts with nobody, and one working day to answer", () => {
  const setup = firstSetup();
  expect(Setup.holds(setup, "direction")).toBe(false);
  expect(spanOf(setup)).toEqual({ days: 1 });
});

test("a role is held by a team or by people", () => {
  const roles = { ...firstSetup().roles, it: { teamId: "t_it", people: [] } };
  const setup = Setup.edit(firstSetup(), { roles, answerIn: "4h" });
  expect(Setup.holds(setup, "it")).toBe(true);
  expect(Setup.holds(setup, "hr")).toBe(false);
  expect(spanOf(setup)).toEqual({ hours: 4 });
});
