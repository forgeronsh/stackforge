import { expect, test } from "vitest";

import { ServiceLevel } from "./service-level.vo.ts";

const rule = (r: Partial<Parameters<typeof ServiceLevel.ruleFor>[1][number]>) => ({
  priority: 1,
  labelId: null,
  hours: null,
  businessDays: null,
  ...r,
});

test("a rule with a label goes before the plain rule of the same priority", () => {
  const rules = [rule({ hours: 24 }), rule({ labelId: "lb_site", hours: 4 })];
  expect(ServiceLevel.ruleFor({ priority: 1, labelIds: ["lb_site"] }, rules)?.hours).toBe(4);
  expect(ServiceLevel.ruleFor({ priority: 1, labelIds: [] }, rules)?.hours).toBe(24);
  expect(ServiceLevel.ruleFor({ priority: 3, labelIds: [] }, rules)).toBeNull();
});

test("hours count calendar time; business days skip the weekend in the team's zone", () => {
  const issue = { priority: 1, labelIds: [] };
  const friday = new Date("2027-01-08T15:30:00Z"); // 16:30 in Paris
  expect(ServiceLevel.deadline(issue, rule({ hours: 24 }), friday, "Europe/Paris")).toEqual(
    new Date("2027-01-09T15:30:00Z"),
  );
  expect(ServiceLevel.deadline(issue, rule({ businessDays: 1 }), friday, "Europe/Paris")).toEqual(
    new Date("2027-01-11T15:30:00Z"),
  );
  const saturday = new Date("2027-01-09T10:00:00Z");
  // Counted from Monday midnight in Paris: Tuesday 00:00 Paris is Monday 23:00 UTC.
  expect(ServiceLevel.deadline(issue, rule({ businessDays: 1 }), saturday, "Europe/Paris")).toEqual(
    new Date("2027-01-11T23:00:00Z"),
  );
});
