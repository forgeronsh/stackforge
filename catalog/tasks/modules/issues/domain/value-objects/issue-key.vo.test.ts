import { expect, test } from "vitest";

import { IssueKey } from "./issue-key.vo.ts";

test("a key is the team key and a number", () => {
  expect(IssueKey.parse(" ops-142 ")).toBe("OPS-142");
  expect(() => IssueKey.parse("OPS-0")).toThrow(/OPS-142/);
  expect(IssueKey.of("", "ENG", 7)).toBe("ENG-7");
  expect(IssueKey.looksLike("", "eng-7")).toBe(true);
  expect(IssueKey.looksLike("", "is_k3v9")).toBe(false);
});
