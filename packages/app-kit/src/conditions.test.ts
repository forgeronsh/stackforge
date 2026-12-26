import { expect, test } from "vitest";

import { conditions } from "./conditions.ts";

const rules = conditions({
  amount: { type: "number", label: "the amount", currency: "EUR" },
  days: { type: "number", label: "the time off", unit: "days" },
  tier: {
    type: "choice",
    label: "the customer",
    options: [
      { value: "key", label: "Key account" },
      { value: "small", label: "Small" },
    ],
  },
  labels: {
    type: "tags",
    label: "the labels",
    options: [
      { value: "bug", label: "Bug" },
      { value: "refund", label: "Refund" },
    ],
  },
  subject: { type: "text", label: "the subject" },
});

test("every condition must hold, and none always does", () => {
  const list = [
    { field: "amount", op: "over", value: 500 },
    { field: "tier", op: "is", value: "key" },
  ] as const;
  expect(rules.holds(list, { amount: 501, tier: "key" })).toBe(true);
  expect(rules.holds(list, { amount: 500, tier: "key" })).toBe(false);
  expect(rules.holds(list, { amount: 501, tier: "small" })).toBe(false);
  expect(rules.holds([], {})).toBe(true);
});

test("each operator on numbers", () => {
  const days = (op: "over" | "under" | "atLeast" | "atMost" | "is", n: number) =>
    rules.holds([{ field: "days", op, value: 10 }], { days: n });
  expect([days("over", 10), days("over", 11)]).toEqual([false, true]);
  expect([days("under", 10), days("under", 9)]).toEqual([false, true]);
  expect([days("atLeast", 9), days("atLeast", 10)]).toEqual([false, true]);
  expect([days("atMost", 11), days("atMost", 10)]).toEqual([false, true]);
  expect([days("is", 11), days("is", 10)]).toEqual([false, true]);
});

test("words compare without their case; tags look inside the list", () => {
  expect(
    rules.holds([{ field: "subject", op: "contains", value: "refund" }], {
      subject: "Refund for order 12",
    }),
  ).toBe(true);
  const labels = (op: "contains" | "anyOf" | "noneOf", value: string | string[]) =>
    rules.holds([{ field: "labels", op, value }], { labels: ["bug"] });
  expect(labels("contains", "bug")).toBe(true);
  expect(labels("anyOf", ["refund", "bug"])).toBe(true);
  expect(labels("noneOf", ["refund"])).toBe(true);
  expect(labels("noneOf", ["bug"])).toBe(false);
});

test("a fact that is not known makes no condition hold, not even a negative one", () => {
  expect(rules.holds([{ field: "tier", op: "isNot", value: "key" }], {})).toBe(false);
  expect(rules.holds([{ field: "tier", op: "noneOf", value: ["key"] }], { tier: null })).toBe(
    false,
  );
});

test("explain says which condition stopped the rule", () => {
  const list = [
    { field: "tier", op: "is", value: "key" },
    { field: "amount", op: "over", value: 500 },
  ] as const;
  expect(rules.explain(list, { tier: "key", amount: 20 })).toEqual([
    { condition: list[0], holds: true, sentence: "the customer is Key account" },
    { condition: list[1], holds: false, sentence: "the amount is over €500" },
  ]);
});

test("the words of a rule, in full and short", () => {
  expect(rules.sentence([])).toBe("always");
  expect(
    rules.sentence([
      { field: "amount", op: "over", value: 1000 },
      { field: "labels", op: "anyOf", value: ["bug", "refund"] },
    ]),
  ).toBe("the amount is over €1,000 and the labels include Bug or Refund");
  expect(rules.short({ field: "amount", op: "over", value: 500 })).toBe("Over €500");
  expect(rules.short({ field: "amount", op: "atMost", value: 9.5 })).toBe("At most €9.50");
  expect(rules.short({ field: "days", op: "over", value: 10 })).toBe("Over 10 days");
  expect(rules.short({ field: "days", op: "over", value: 1 })).toBe("Over 1 day");
  expect(rules.short({ field: "tier", op: "is", value: "key" })).toBe("Key account");
  expect(rules.short({ field: "subject", op: "contains", value: "refund" })).toBe("“refund”");
});

test("a condition that does not fit its fact is refused before it is stored", () => {
  const fits = (value: unknown) => rules.schema.safeParse(value).success;
  expect(fits({ field: "amount", op: "over", value: 500 })).toBe(true);
  expect(fits({ field: "tier", op: "anyOf", value: ["key", "small"] })).toBe(true);
  expect(fits({ field: "amount", op: "over", value: "500" })).toBe(false);
  expect(fits({ field: "amount", op: "contains", value: 5 })).toBe(false);
  expect(fits({ field: "tier", op: "is", value: "gold" })).toBe(false);
  expect(fits({ field: "tier", op: "anyOf", value: [] })).toBe(false);
  expect(fits({ field: "subject", op: "is", value: "" })).toBe(false);
  expect(fits({ field: "toString", op: "is", value: "x" })).toBe(false);
});
