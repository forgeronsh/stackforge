import { expect, test } from "vitest";

import { Rule, type RuleRow } from "./rule.entity.ts";

const rule = (when: RuleRow["when"]) =>
  Rule.create({
    id: "ru_1",
    when,
    conditions: [],
    steps: [{ do: "solve" }],
    on: true,
    position: 0,
  });
const at = (iso: string) => new Date(iso);

test("a silent customer is waited for the days asked", () => {
  const five = rule({ on: "silent", days: 5 });
  const since = at("2027-01-01T09:00:00Z");
  expect(Rule.ripe(five, at("2027-01-06T08:59:00Z"), { since, due: null })).toBe(false);
  expect(Rule.ripe(five, at("2027-01-06T09:00:00Z"), { since, due: null })).toBe(true);
  expect(Rule.ripe(five, at("2027-02-01T09:00:00Z"), { since: null, due: null })).toBe(false);
});

test("a reply about to be due is told before", () => {
  const soon = rule({ on: "due", minutes: 15 });
  const due = at("2027-01-01T10:00:00Z");
  expect(Rule.ripe(soon, at("2027-01-01T09:44:00Z"), { since: null, due })).toBe(false);
  expect(Rule.ripe(soon, at("2027-01-01T09:45:00Z"), { since: null, due })).toBe(true);
});

test("a rule about a new ticket has no time of its own", () => {
  const now = at("2027-01-01T09:00:00Z");
  expect(Rule.ripe(rule({ on: "opened" }), now, { since: now, due: now })).toBe(false);
});

test("a rule does something", () => {
  expect(() => Rule.create({ ...rule({ on: "opened" }), steps: [] })).toThrow(/[Ii]nvalid|[Tt]oo/);
});
