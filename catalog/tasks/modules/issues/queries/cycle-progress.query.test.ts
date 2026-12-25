import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { scheduleCycles } from "../../planning/actions/schedule-cycles.action.ts";
import { rollCycles } from "../../planning/triggers/roll-cycles.trigger.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { bulkUpdateIssues } from "../actions/bulk-update-issues.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { snapshotCycles } from "../triggers/snapshot-cycles.trigger.ts";
import { cycleProgress } from "./cycle-progress.query.ts";

test("scope, started, done in points, success, the burn-up, then capacity", async () => {
  const { app, team } = await withIssues();
  await app.run(updateTeam, { teamId: team.id, settings: { cycles: { enabled: true } } });
  const [first, second] = (await app.run(scheduleCycles, { teamId: team.id })).created;
  await app.run(updateIssue, { issue: "OPS-1", estimate: 5, cycleId: first!.id });
  await app.run(updateIssue, { issue: "OPS-2", estimate: 3, cycleId: first!.id });
  await app.run(updateIssue, { issue: "OPS-3", cycleId: first!.id });
  await app.runJob(snapshotCycles);
  await app.run(bulkUpdateIssues, { issues: ["OPS-1"], family: "completed" });
  await app.run(bulkUpdateIssues, { issues: ["OPS-2"], family: "started" });
  app.clock.jump("1 day");
  await app.runJob(snapshotCycles);
  const now = await app.run(cycleProgress, { cycleId: first!.id });
  expect(now).toMatchObject({ unit: "points", scope: 9, started: 3, completed: 5, capacity: null });
  expect(now.success).toBe(64);
  expect(now.days.map((d) => [d.day, d.scope, d.started, d.completed])).toEqual([
    ["2027-01-01", 9, 0, 0],
    ["2027-01-02", 9, 3, 5],
  ]);
  app.clock.set("2027-01-12T09:00:00Z");
  await app.runJob(rollCycles);
  expect((await app.run(cycleProgress, { cycleId: second!.id })).capacity).toBe(5);
});
