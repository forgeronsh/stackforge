import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { listIssues } from "../../issues/queries/list-issues.query.ts";
import { updateIssue } from "../../issues/actions/update-issue.action.ts";
import { listViews } from "../queries/list-views.query.ts";
import { saveView } from "./save-view.action.ts";

test("a saved view filters the issues of whoever opens it", async () => {
  const { app, team } = await withIssues();
  const bob = app.as({ profile: "member", id: "p_bob" });
  await app.run(updateIssue, { issue: "OPS-1", assigneeId: "p_ada", priority: 1 });
  await app.run(updateIssue, { issue: "OPS-2", assigneeId: "p_bob" });
  const view = await app.run(saveView, {
    name: "Mine or urgent",
    teamId: team.id,
    filter: { any: [{ assigneeIds: ["me"] }, { priorities: [1] }] },
    display: { groupBy: "priority" },
  });
  expect(view).toMatchObject({ ownerId: "p_ada", shared: false, display: { layout: "list" } });
  const keys = async (who: typeof app, viewId: string) =>
    (await who.run(listIssues, { viewId })).map((i) => i.key);
  expect(await keys(app, view.id)).toEqual(["OPS-1"]);
  await expect(bob.run(listIssues, { viewId: view.id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await app.run(saveView, { viewId: view.id, shared: true });
  // Bob is not in OPS yet: a team view reaches its members.
  expect(await bob.run(listViews, {})).toEqual([]);
  await app.run(saveView, { viewId: view.id, teamId: null });
  expect((await bob.run(listViews, {})).map((v) => v.name)).toEqual(["Mine or urgent"]);
  expect(await keys(bob, view.id)).toEqual(["OPS-1", "OPS-2"]);
});

test("only its owner changes a private view; an archived one leaves the list", async () => {
  const { app } = await withIssues();
  const bob = app.as({ profile: "member", id: "p_bob" });
  const view = await bob.run(saveView, { name: "Bob's", filter: { families: ["started"] } });
  await expect(app.run(saveView, { viewId: view.id, name: "Mine now" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await bob.run(saveView, { viewId: view.id, archive: true });
  expect(await bob.run(listViews, {})).toEqual([]);
  expect((await bob.run(listViews, { archived: true })).map((v) => v.id)).toEqual([view.id]);
  await bob.run(saveView, { viewId: view.id, archive: false });
  expect((await bob.run(listViews, {})).map((v) => v.id)).toEqual([view.id]);
});
