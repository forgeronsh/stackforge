import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { relations } from "../data/tables/relations.table.ts";
import { getIssue } from "../queries/get-issue.query.ts";
import { relateIssues } from "./relate-issues.action.ts";

test("links two issues once, seen from both sides, and unlinks them", async () => {
  const { app, one, two, three } = await withIssues();
  await app.run(relateIssues, { issue: "OPS-1", kind: "blocks", other: "OPS-2" });
  await app.run(relateIssues, { issue: "OPS-2", kind: "blockedBy", other: "OPS-1" });
  await app.run(relateIssues, { issue: "OPS-3", kind: "related", other: "OPS-1" });
  expect(await app.rows(relations)).toHaveLength(2);
  const seen = await app.run(getIssue, { issue: "OPS-1" });
  expect(seen.relations.map((r) => [r.kind, r.issue.id])).toEqual([
    ["blocks", two.id],
    ["related", three.id],
  ]);
  const fromTwo = await app.run(getIssue, { issue: "OPS-2" });
  expect(fromTwo.relations.map((r) => [r.kind, r.issue.id])).toEqual([["blockedBy", one.id]]);
  const removed = await app.run(relateIssues, {
    issue: "OPS-1",
    kind: "related",
    other: "OPS-3",
    remove: true,
  });
  expect(removed.removed).toBe(true);
  expect(await app.rows(relations)).toHaveLength(1);
  await expect(
    app.run(relateIssues, { issue: "OPS-1", kind: "related", other: "OPS-1" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});
