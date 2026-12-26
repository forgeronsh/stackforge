import { expect, it } from "vitest";

import { DEFAULT_TYPES } from "./defaults.ts";
import { readSentence } from "./sentence.ts";

/** A Wednesday. */
const TODAY = "2026-12-16";
const read = (text: string) => readSentence(text, DEFAULT_TYPES, TODAY);

it("reads days off, with the days", () => {
  expect(read("3 days off next week")).toEqual({
    type: "timeoff",
    values: { from: "2026-12-21", to: "2026-12-23" },
    said: "Time off, Dec 21 to Dec 23",
  });
  expect(read("vacances la semaine prochaine")?.values).toEqual({
    from: "2026-12-21",
    to: "2026-12-25",
  });
});

it("reads what to buy, and its price", () => {
  const found = read("buy a new saw for €1,250.50");
  expect(found?.type).toBe("purchase");
  expect(found?.values).toMatchObject({ title: "Buy a new saw for €1,250.50", amount: "1250.5" });
});

it("does not take any number for an amount", () => {
  expect(read("buy 2 screens please")?.values.amount).toBeUndefined();
});

it("says nothing when it is not sure", () => {
  expect(read("laptop")).toBeNull();
  expect(read("zorglub blip blop")).toBeNull();
});
