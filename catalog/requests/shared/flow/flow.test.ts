import { expect, test } from "vitest";

import { addWorking, nextWorkdays, period, workdays } from "./dates.ts";
import { DEFAULT_TYPES } from "./defaults.ts";
import {
  advance,
  answer,
  approvalsOf,
  emptyLanes,
  flowOf,
  statusOf,
  titleOf,
  turnOf,
  waitingOn,
  type Approvers,
} from "./flow.ts";
import { factsOf, missing, shown, titleFrom } from "./form.ts";

const approvers: Approvers = {
  manager: ["ines"],
  owner: ["ines"],
  finance: ["sofia", "marc"],
  direction: ["camille", "ines"],
  it: ["hugo"],
  hr: [],
  office: ["ines"],
};
const purchase = DEFAULT_TYPES.find((t) => t.id === "purchase")!;
const flow = (amount: number) =>
  flowOf(purchase.rules, purchase.after, { amount, days: null }, approvers);
const said = (by: string, ok = true) => ({ by, ok, at: "2027-01-01T09:00:00.000Z", note: null });

test("the amount decides who is asked", () => {
  const steps = (amount: number) =>
    approvalsOf(flow(amount)).map((s) => [titleOf(s), s.state, s.lanes.at(-1)!.why]);
  expect(steps(100)).toEqual([
    ["Manager", "todo", null],
    ["Finance", "skipped", "Only over €500"],
    ["Direction", "skipped", "Only over €5,000"],
  ]);
  // At the limit, not over it.
  expect(steps(500)[1]![1]).toBe("skipped");
  expect(steps(6000)).toEqual([
    ["Manager", "todo", null],
    ["Finance and Direction", "todo", "Over €5,000"],
  ]);
});

test("one step after the other, then what is to do", () => {
  let steps = advance(flow(6000));
  expect(waitingOn(steps)).toEqual(["ines"]);
  steps = advance(answer(steps, "m", said("ines")));
  expect(waitingOn(steps)).toEqual(["sofia", "marc", "camille", "ines"]);
  steps = advance(answer(steps, "f", said("marc")));
  // Finance is done with one yes; Direction still waits.
  expect(waitingOn(steps)).toEqual(["camille", "ines"]);
  expect(statusOf(steps)).toBe("waiting");
  steps = advance(answer(steps, "d", said("camille")));
  expect(statusOf(steps)).toBe("doing");
  expect(turnOf(steps, "ines")?.title).toBe("Order and delivery");
  steps = advance(answer(steps, "order", said("ines")));
  expect(statusOf(steps)).toBe("approved");
});

test("one no ends it, whoever else is asked", () => {
  const first = advance(answer(advance(flow(6000)), "m", said("ines")));
  const steps = advance(answer(first, "d", said("camille", false)));
  expect(statusOf(steps)).toBe("declined");
});

test("everyone must agree, and nobody counts twice", () => {
  const rules = [{ ...purchase.rules[1]!, when: null, mode: "all" as const }];
  let steps = advance(flowOf(rules, [], { amount: null, days: null }, approvers));
  steps = answer(answer(steps, "f", said("sofia")), "f", said("sofia"));
  expect(steps[0]!.lanes[0]!.answers).toHaveLength(1);
  expect(waitingOn(steps)).toEqual(["marc"]);
  expect(turnOf(steps, "sofia")).toBeUndefined();
  expect(statusOf(answer(steps, "f", said("marc")))).toBe("approved");
});

test("a role that nobody holds is named", () => {
  const training = DEFAULT_TYPES.find((t) => t.id === "training")!;
  const steps = flowOf(training.rules, training.after, { amount: 10, days: null }, approvers);
  expect(emptyLanes(steps).map((l) => l.who)).toEqual(["hr", "hr"]);
});

test("days are working days", () => {
  // Friday to Monday.
  expect(workdays("2027-01-01", "2027-01-04")).toBe(2);
  expect(workdays("2027-01-04", "2027-01-01")).toBe(0);
  expect(nextWorkdays("2027-01-02", 2)).toEqual(["2027-01-04", "2027-01-05"]);
  const friday = new Date("2027-01-01T16:00:00Z");
  expect(addWorking(friday, { days: 1 }).toISOString()).toBe("2027-01-04T16:00:00.000Z");
  expect(addWorking(friday, { hours: 10 }).toISOString()).toBe("2027-01-04T02:00:00.000Z");
  expect(period("2027-01-01", "2027-01-01")).toBe("Jan 1");
});

test("a form says what is missing and how the request reads", () => {
  const { fields } = purchase;
  expect(missing(fields, { title: "Saw" }).map((f) => f.id)).toEqual(["amount", "why"]);
  const values = { title: "Saw", amount: "12.5", why: "Broken", supplier: "Felder" };
  expect(missing(fields, values)).toEqual([]);
  expect(missing(fields, { ...values, amount: "0" }).map((f) => f.id)).toEqual(["amount"]);
  expect(factsOf(fields, values)).toEqual({ amount: 12.5, days: null });
  expect(shown(fields, values)).toEqual([
    ["Supplier", "Felder"],
    ["Why", "Broken"],
  ]);
  const off = DEFAULT_TYPES.find((t) => t.id === "timeoff")!.fields;
  const dates = { kind: "RTT", from: "2027-01-04", to: "2027-01-05" };
  expect(titleFrom("Time off", off, dates)).toBe("RTT, Jan 4 to Jan 5");
  expect(shown(off, dates)).toContainEqual(["Dates", "Jan 4 to Jan 5, 2 working days"]);
  expect(missing(off, { ...dates, to: "2027-01-01" }).map((f) => f.id)).toEqual(["period"]);
  expect(missing(off, { ...dates, kind: "Moon" }).map((f) => f.id)).toEqual(["kind"]);
});
