import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { addLabel } from "../../teams/actions/add-label.action.ts";
import { createTeam } from "../../teams/actions/create-team.action.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { scheduleCycles } from "../../planning/actions/schedule-cycles.action.ts";
import { bulkUpdateIssues } from "../actions/bulk-update-issues.action.ts";
import { createIssue } from "../actions/create-issue.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { listIssues } from "./list-issues.query.ts";

test("filters by assignee, label, priority, family, words and due date", async () => {
  const { app, team, one } = await withIssues();
  const bug = await app.run(addLabel, { teamId: team.id, name: "Bug" });
  await app.run(updateIssue, {
    issue: "OPS-1",
    assigneeId: "p_ada",
    labelIds: [bug.id],
    priority: 1,
  });
  await app.run(updateIssue, {
    issue: "OPS-2",
    assigneeId: "p_bob",
    priority: 3,
    dueDate: "2027-01-10",
  });
  await app.run(updateIssue, { issue: "OPS-3", description: "The rolling door of gate 2" });
  const keys = async (input: Parameters<typeof app.run<typeof listIssues>>[1]) =>
    (await app.run(listIssues, input)).map((i) => i.key);
  expect(await keys({ assigneeIds: ["me"] })).toEqual(["OPS-1"]);
  expect(await keys({ assigneeIds: ["none", "p_bob"] })).toEqual(["OPS-2", "OPS-3"]);
  expect(await keys({ labelIds: [bug.id] })).toEqual(["OPS-1"]);
  expect(await keys({ priorities: [1, 3] })).toEqual(["OPS-1", "OPS-2"]);
  expect(await keys({ families: ["started"] })).toEqual([]);
  expect(await keys({ search: "ROLLING" })).toEqual(["OPS-3"]);
  expect(await keys({ search: "rollnig" })).toEqual(["OPS-3"]);
  expect(await keys({ search: "ops-2" })).toEqual(["OPS-2"]);
  expect(await keys({ dueBefore: "2027-01-31" })).toEqual(["OPS-2"]);
  expect(await keys({ orderBy: "priority" })).toEqual(["OPS-1", "OPS-2", "OPS-3"]);
  expect(await keys({ orderBy: "due" })).toEqual(["OPS-2", "OPS-1", "OPS-3"]);
  expect(await keys({ subscriberId: "p_bob" })).toEqual(["OPS-2"]);
  expect(one.creatorId).toBe("p_ada");
});

test("top level, by parent, by team, and private teams left out", async () => {
  const { app, team, one } = await withIssues();
  const child = await app.run(createIssue, { teamId: team.id, title: "Rollers", parentId: one.id });
  const hr = await app.run(createTeam, { key: "HR", name: "People" });
  await app.run(createIssue, { teamId: hr.id, title: "Payslips" });
  await app.run(updateTeam, { teamId: hr.id, private: true });
  expect((await app.run(listIssues, { parentId: one.id })).map((i) => i.id)).toEqual([child.id]);
  expect(await app.run(listIssues, { topLevel: true, teamId: team.id })).toHaveLength(3);
  const bob = app.as({ profile: "member", id: "p_bob" });
  expect((await bob.run(listIssues, {})).map((i) => i.key)).not.toContain("HR-1");
  expect(await bob.run(listIssues, { teamId: hr.id })).toEqual([]);
  expect((await app.run(listIssues, { teamId: hr.id })).map((i) => i.key)).toEqual(["HR-1"]);
});

test("advanced filters: groups of which one is met, every label, the current cycle, stale issues", async () => {
  const { app, team } = await withIssues();
  const bug = await app.run(addLabel, { teamId: team.id, name: "Bug", color: "#eb5757" });
  const site = await app.run(addLabel, { teamId: team.id, name: "Site", color: "#4ea7fc" });
  await app.run(updateIssue, { issue: "OPS-1", labelIds: [bug.id, site.id], priority: 2 });
  await app.run(updateIssue, { issue: "OPS-2", labelIds: [bug.id], assigneeId: "p_ada" });
  const keys = async (filter: object) =>
    (await app.run(listIssues, filter as never)).map((i) => i.key);
  expect(await keys({ allLabelIds: [bug.id, site.id] })).toEqual(["OPS-1"]);
  expect(
    await keys({ labelIds: [bug.id], any: [{ priorities: [2] }, { assigneeIds: ["none"] }] }),
  ).toEqual(["OPS-1"]);
  expect(await keys({ any: [{ assigneeIds: ["me"] }, { labelIds: [site.id] }] })).toEqual([
    "OPS-1",
    "OPS-2",
  ]);
  expect(await keys({ projectIds: ["none"], cycleIds: ["none"] })).toEqual([
    "OPS-1",
    "OPS-2",
    "OPS-3",
  ]);

  await app.run(updateTeam, { teamId: team.id, settings: { cycles: { enabled: true } } });
  await app.run(scheduleCycles, { teamId: team.id });
  await app.run(bulkUpdateIssues, { issues: ["OPS-3"], family: "started" });
  expect(await keys({ cycleIds: ["current"] })).toEqual(["OPS-3"]);

  app.clock.advance(20 * 86_400_000);
  await app.run(updateIssue, { issue: "OPS-2", title: "Order more boxes" });
  expect(await keys({ staleDays: 14 })).toEqual(["OPS-1", "OPS-3"]);
});
