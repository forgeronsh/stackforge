import { expect, test } from "vitest";

import { IssueLink } from "./issue-link.entity.ts";

const filed = IssueLink.create({
  id: "is_1",
  key: "OPS-1",
  title: "Book trucks",
  companyId: "co_1",
  dealId: null,
  personId: null,
  authorId: "p_ada",
  at: new Date(0),
});

test("an issue shows what Tasks says of it, else what was filed", () => {
  const state = { id: "is_1", title: "Book two trucks", status: "Done", closed: true };
  expect(IssueLink.now(filed, state)).toEqual({ ...state, key: "OPS-1" });
  expect(IssueLink.now(filed, undefined)).toEqual({
    id: "is_1",
    key: "OPS-1",
    title: "Book trucks",
    status: null,
    closed: false,
  });
});
