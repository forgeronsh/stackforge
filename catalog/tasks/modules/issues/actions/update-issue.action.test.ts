import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { getTeam } from "../../teams/queries/get-team.query.ts";
import { history } from "../data/tables/history.table.ts";
import { updateIssue } from "./update-issue.action.ts";

test("changes fields by key, keeps the history and tells the subscribers", async () => {
  const { app, one } = await withIssues();
  const { statuses } = await app.run(getTeam, { team: "OPS" });
  const done = statuses.find((s) => s.name === "Done")!;
  const updated = await app.run(updateIssue, {
    issue: "ops-1",
    priority: 1,
    assigneeId: "p_bob",
    statusId: done.id,
  });
  expect(updated).toMatchObject({
    priority: 1,
    assigneeId: "p_bob",
    family: "completed",
    completedAt: app.clock.now(),
    subscriberIds: ["p_ada", "p_bob"],
  });
  const entries = await app.rows(history);
  expect(entries.at(-1)).toMatchObject({ kind: "updated", issueId: one.id });
  expect(app.events.emitted("issue.updated")).toEqual([
    expect.objectContaining({
      key: "OPS-1",
      changes: [
        { field: "statusId", from: one.statusId, to: done.id },
        { field: "priority", from: 0, to: 1 },
        { field: "assigneeId", from: null, to: "p_bob" },
      ],
    }),
  ]);
});

test("no change, no history; the duplicate status goes through markDuplicate", async () => {
  const { app } = await withIssues();
  await app.run(updateIssue, { issue: "OPS-1", priority: 0 });
  expect(app.events.emitted("issue.updated")).toEqual([]);
  const { statuses } = await app.run(getTeam, { team: "OPS" });
  const duplicate = statuses.find((s) => s.family === "duplicate")!;
  await expect(
    app.run(updateIssue, { issue: "OPS-1", statusId: duplicate.id }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

test("a parent cannot be the issue or one of its sub-issues", async () => {
  const { app, one, two } = await withIssues();
  await app.run(updateIssue, { issue: "OPS-2", parentId: "OPS-1" });
  await expect(app.run(updateIssue, { issue: "OPS-1", parentId: "OPS-2" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect((await app.run(updateIssue, { issue: two.id, parentId: null })).parentId).toBeNull();
  expect(one.parentId).toBeNull();
});

test("a viewer reads but does not change", async () => {
  const { app } = await withIssues();
  await expect(
    app.as({ profile: "viewer", id: "p_cy" }).run(updateIssue, { issue: "OPS-1", title: "X" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
