import { expect, test } from "vitest";

import { Color } from "./color.vo.ts";

test("a colour is # and six hexadecimal digits, lower case", () => {
  expect(Color.parse("#C8371E")).toBe("#c8371e");
  expect(() => Color.parse("red")).toThrow(/colour/);
  expect(() => Color.parse("#fff")).toThrow(/colour/);
});
