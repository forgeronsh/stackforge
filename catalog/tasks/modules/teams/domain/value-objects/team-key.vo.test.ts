import { expect, test } from "vitest";

import { TeamKey } from "./team-key.vo.ts";

test("a key is upper case letters and digits, starting with a letter", () => {
  expect(TeamKey.parse(" ops ")).toBe("OPS");
  expect(TeamKey.parse("Eng2")).toBe("ENG2");
  expect(() => TeamKey.parse("2ENG")).toThrow(/team key/);
  expect(() => TeamKey.parse("OPS-1")).toThrow(/team key/);
  expect(() => TeamKey.parse("TOOLONGKEY")).toThrow(/team key/);
});
