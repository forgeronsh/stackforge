import { expect, test } from "vitest";

import { chainOf, Person, type PersonRow } from "./person.entity.ts";

const person = (values: Partial<PersonRow> = {}): PersonRow =>
  Person.create({
    id: "pe_tom",
    memberId: "tom",
    name: "Tom Garnier",
    title: "Customer support",
    teamId: null,
    managerId: null,
    site: "Lyon",
    startOn: "2026-03-01",
    contract: "permanent",
    contractEndOn: null,
    workTime: null,
    above: [],
    leaveOn: null,
    gone: false,
    ...values,
  } as PersonRow);

test("someone is here from their first day to their last", () => {
  const tom = person({ leaveOn: "2026-12-31" });
  expect(Person.isHere(tom, "2026-02-28")).toBe(false);
  expect(Person.isHere(tom, "2026-03-01")).toBe(true);
  expect(Person.isHere(tom, "2026-12-31")).toBe(true);
  expect(Person.isHere(tom, "2027-01-01")).toBe(false);
  expect(Person.isHere(person({ gone: true }), "2026-06-01")).toBe(false);
});

test("contractors and temporary workers earn no leave", () => {
  expect(Person.earns(person())).toBe(true);
  expect(Person.earns(person({ contract: "contractor" }))).toBe(false);
  expect(Person.earns(person({ contract: "temporary" }))).toBe(false);
});

test("the chain climbs nearest first, and a loop never makes someone their own manager", () => {
  const managers = new Map([
    ["tom", "lea"],
    ["lea", "camille"],
    ["camille", null],
  ]);
  expect(chainOf("tom", managers)).toEqual(["lea", "camille"]);
  expect(chainOf("camille", managers)).toEqual([]);
  managers.set("camille", "tom");
  expect(chainOf("tom", managers)).toEqual(["lea", "camille"]);
  expect(chainOf("lea", new Map([["lea", "lea"]]))).toEqual([]);
});
