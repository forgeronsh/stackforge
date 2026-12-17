import { expect, test } from "vitest";

import { IssueKeyRecord } from "./issue-key.entity.ts";

test("a key record points a key to an issue", () => {
  expect(
    IssueKeyRecord.create({ id: "OPS-1", issueId: "is_1", teamId: "tm_1", number: 1 }),
  ).toEqual({
    id: "OPS-1",
    issueId: "is_1",
    teamId: "tm_1",
    number: 1,
  });
  expect(() =>
    IssueKeyRecord.create({ id: "OPS-0", issueId: "is_1", teamId: "tm_1", number: 0 }),
  ).toThrow(/greater than or equal|too_small/);
});
