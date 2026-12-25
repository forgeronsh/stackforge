import { expect, test } from "vitest";

import { Journey, planStep } from "./journey.entity.ts";

const step = { title: "Pick a buddy", phase: 0, days: -14 };
const who = { person: "pe_nina", manager: "pe_hugo" };

test("a step goes to the person, the manager, HR or someone named", () => {
  const owner = (name: string) => planStep({ ...step, owner: name }, "2027-01-04", who).ownerId;
  expect(["person", "manager", "hr", "pe_lea"].map(owner)).toEqual([
    "pe_nina",
    "pe_hugo",
    null,
    "pe_lea",
  ]);
  const alone = { ...who, manager: null };
  expect(planStep({ ...step, owner: "manager" }, "2027-01-04", alone)).toEqual({
    ownerId: null,
    due: "2026-12-21",
  });
});

test("a journey is an arrival or a departure", () => {
  const journey = { id: "jo_1", personId: "pe_nina", on: "2027-01-04", checklist: "Newcomer" };
  expect(Journey.create({ ...journey, kind: "arrival", cancelled: false }).kind).toBe("arrival");
  expect(() =>
    Journey.create({ ...journey, kind: "holiday" as "arrival", cancelled: false }),
  ).toThrow(/kind/);
});
