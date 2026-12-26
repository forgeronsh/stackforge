import { expect, test } from "vitest";

import { Paper } from "./paper.entity.ts";

test("a paper has a name and a day", () => {
  const paper = { id: "pa_1", personId: "pe_1", on: "2026-12-01", fileKey: "documents/fi_1" };
  expect(Paper.create({ ...paper, name: " Contract " }).name).toBe("Contract");
  expect(() => Paper.create({ ...paper, name: " " })).toThrow(/name/);
});
