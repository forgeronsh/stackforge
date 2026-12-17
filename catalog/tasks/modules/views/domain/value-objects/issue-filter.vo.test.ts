import { expect, test } from "vitest";

import { IssueFilter, ViewDisplay } from "./issue-filter.vo.ts";

test("a filter swaps 'me' for the person who looks, in its groups too", () => {
  const filter = IssueFilter.create({
    assigneeIds: ["me", "none"],
    any: [{ creatorIds: ["me"] }, { subscriberId: "me", priorities: [1] }],
  });
  expect(IssueFilter.resolve(filter, "p_ada")).toEqual({
    assigneeIds: ["p_ada", "none"],
    any: [{ creatorIds: ["p_ada"] }, { subscriberId: "p_ada", priorities: [1] }],
  });
  expect(IssueFilter.isEmpty(IssueFilter.create({}))).toBe(true);
  expect(IssueFilter.isEmpty(filter)).toBe(false);
});

test("a filter refuses empty lists and unknown families", () => {
  expect(() => IssueFilter.parse({ labelIds: [] })).toThrow(/>=1|at least/i);
  expect(() => IssueFilter.parse({ families: ["doing"] })).toThrow(/Invalid option/i);
});

test("a display falls back to a list grouped by status", () => {
  expect(ViewDisplay.parse({})).toMatchObject({
    layout: "list",
    groupBy: "status",
    orderBy: "manual",
  });
});
