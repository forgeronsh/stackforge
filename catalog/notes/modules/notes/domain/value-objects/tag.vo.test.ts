import { expect, test } from "vitest";

import { Tag } from "./tag.vo.ts";

test("a tag is trimmed and lower case", () => {
  expect(Tag.parse("  Meeting ")).toBe("meeting");
  expect(Tag.parse("q1-plan")).toBe("q1-plan");
});

test("a tag has no spaces or signs", () => {
  expect(() => Tag.parse("two words")).toThrow(/1 to 30/);
  expect(() => Tag.parse("-start")).toThrow(/1 to 30/);
  expect(() => Tag.parse("")).toThrow(/1 to 30/);
});

test("duplicates go, the order stays", () => {
  expect(Tag.unique("", ["b", "a", "b"])).toEqual(["b", "a"]);
});
