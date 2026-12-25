import { expect, test } from "vitest";

import { NextStep, type StepRow } from "./next-step.entity.ts";

const step: StepRow = {
  id: "st_1",
  title: "Call Paul",
  kind: "call",
  companyId: "co_1",
  dealId: null,
  personId: null,
  dueOn: "2027-01-04",
  ownerId: "p_ada",
  doneAt: null,
  entryId: null,
};

test("a call done is a call, a mail done is a note", () => {
  expect(NextStep.entryKind(step)).toBe("call");
  expect(NextStep.entryKind({ ...step, kind: "email" })).toBe("note");
});

test("a due date is a day", () => {
  expect(() => NextStep.create({ ...step, dueOn: "tomorrow" })).toThrow(/dueOn/);
});
