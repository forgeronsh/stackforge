import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { Person } from "../../directory/index.ts";
import { DEFAULT_RULES } from "../domain/entities/rules.entity.ts";
import { leavePolicy } from "./leave.policy.ts";

const asker = (memberId: string, above: string[]) =>
  Person.create({
    id: "pe_1",
    memberId,
    name: "Someone",
    title: "",
    teamId: null,
    managerId: null,
    site: "",
    startOn: "2020-01-06",
    contract: null,
    contractEndOn: null,
    workTime: null,
    above,
    leaveOn: null,
    gone: false,
  });
const may = (id: string, of: ReturnType<typeof asker>, rules = DEFAULT_RULES) => {
  const levels = id === "julie" ? ["read", "write", "hr"] : ["read", "write"];
  const person = testPerson(id, { levels });
  return leavePolicy.rules.decide!({ person, caller: person }, { asker: of, rules });
};

test("a manager above or HR decides, never the person", () => {
  const tom = asker("tom", ["lea", "camille"]);
  expect(["lea", "camille", "julie"].map((id) => may(id, tom))).toEqual([true, true, true]);
  expect(["tom", "sacha"].map((id) => may(id, tom))).toEqual([false, false]);
  expect(may("lea", tom, { ...DEFAULT_RULES, decide: "hr" })).toBe(false);
});

test("HR decides for themselves only when nobody is above", () => {
  expect(may("julie", asker("julie", ["camille"]))).toBe(false);
  expect(may("julie", asker("julie", []))).toBe(true);
});
