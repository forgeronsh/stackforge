import { expect, test } from "vitest";

import { change, FIGURES, niceTop } from "./figures.ts";

const [opened, firstReply, onTime] = FIGURES as [
  (typeof FIGURES)[0],
  (typeof FIGURES)[0],
  (typeof FIGURES)[0],
];

test("a shorter wait is good news, more tickets is no news", () => {
  expect(change(firstReply, 30, 40)).toEqual({ text: "-25%", up: false, tone: "success" });
  expect(change(onTime, 80, 90)).toMatchObject({ text: "-11%", tone: "danger" });
  expect(change(opened, 20, 10)).toEqual({ text: "+100%", up: true, tone: "neutral" });
  expect(change(opened, 10, 10)?.text).toBe("same");
});

test("nothing is compared with nothing", () => {
  expect(change(opened, 4, 0)).toBeNull();
  expect(change(onTime, null, 90)).toBeNull();
});

test("the scale splits in four round steps", () => {
  expect([0, 3, 9, 37, 95, 410].map(niceTop)).toEqual([4, 4, 10, 40, 100, 800]);
});
