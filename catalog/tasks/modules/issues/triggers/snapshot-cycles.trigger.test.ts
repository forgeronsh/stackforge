import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { scheduleCycles } from "../../planning/actions/schedule-cycles.action.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { snapshots } from "../data/tables/snapshots.table.ts";
import { snapshotCycles } from "./snapshot-cycles.trigger.ts";

test("one line per running cycle and day, written again during the day", async () => {
  const { app, team } = await withIssues();
  await app.run(updateTeam, {
    teamId: team.id,
    settings: { cycles: { enabled: true }, estimates: { scale: "none" } },
  });
  const [first] = (await app.run(scheduleCycles, { teamId: team.id })).created;
  await app.run(updateIssue, { issue: "OPS-1", cycleId: first!.id });
  await app.runJob(snapshotCycles);
  await app.run(updateIssue, { issue: "OPS-2", cycleId: first!.id });
  await app.runJob(snapshotCycles, { runId: "again" });
  expect((await app.rows(snapshots)).map((s) => [s.id, s.unit, s.scope])).toEqual([
    [`${first!.id}:2027-01-01`, "issues", 2],
  ]);
});
