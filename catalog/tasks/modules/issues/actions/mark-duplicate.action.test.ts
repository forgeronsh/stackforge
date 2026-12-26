import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { getIssue } from "../queries/get-issue.query.ts";
import { markDuplicate } from "./mark-duplicate.action.ts";
import { subscribeIssue } from "./subscribe-issue.action.ts";

test("a duplicate goes to Duplicate, links to the original, its followers follow it", async () => {
  const { app, one, three } = await withIssues();
  await app.as({ profile: "member", id: "p_bob" }).run(subscribeIssue, { issue: "OPS-3" });
  const dup = await app.run(markDuplicate, { issue: "OPS-3", of: "OPS-1" });
  expect(dup).toMatchObject({
    family: "duplicate",
    duplicateOfId: one.id,
    canceledAt: app.clock.now(),
  });
  const original = await app.run(getIssue, { issue: "OPS-1" });
  expect(original.issue.subscriberIds).toEqual(["p_ada", "p_bob"]);
  expect(original.relations).toEqual([
    { kind: "duplicatedBy", issue: expect.objectContaining({ id: three.id }) },
  ]);
  await expect(app.run(markDuplicate, { issue: "OPS-1", of: "OPS-3" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(app.run(markDuplicate, { issue: "OPS-1", of: "OPS-1" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

test("undo puts it back in triage, without the link", async () => {
  const { app } = await withIssues();
  await app.run(markDuplicate, { issue: "OPS-3", of: "OPS-1" });
  const back = await app.run(markDuplicate, { issue: "OPS-3", of: "OPS-1", undo: true });
  expect(back).toMatchObject({ family: "triage", duplicateOfId: null });
  expect((await app.run(getIssue, { issue: "OPS-1" })).relations).toEqual([]);
  await expect(
    app.run(markDuplicate, { issue: "OPS-3", of: "OPS-1", undo: true }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});
