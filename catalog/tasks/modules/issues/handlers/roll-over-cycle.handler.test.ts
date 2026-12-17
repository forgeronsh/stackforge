import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { scheduleCycles } from "../../planning/actions/schedule-cycles.action.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { bulkUpdateIssues } from "../actions/bulk-update-issues.action.ts";
import { createIssue } from "../actions/create-issue.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { listIssues } from "../queries/list-issues.query.ts";

test("started issues join the current cycle; at its end the open ones roll over", async () => {
  const { app, team } = await withIssues();
  await app.run(updateTeam, { teamId: team.id, settings: { cycles: { enabled: true } } });
  const [first, second] = (await app.run(scheduleCycles, { teamId: team.id })).created;
  await app.run(bulkUpdateIssues, { issues: ["OPS-1"], family: "started" });
  await app.run(bulkUpdateIssues, { issues: ["OPS-2"], family: "completed" });
  await app.run(bulkUpdateIssues, { issues: ["OPS-3"], family: "unstarted" });
  await app.run(updateIssue, { issue: "OPS-3", cycleId: first!.id });
  const backlog = await app.run(createIssue, {
    teamId: team.id,
    title: "Someday",
    cycleId: first!.id,
  });
  const cycleOf = async () =>
    Object.fromEntries((await app.run(listIssues, {})).map((i) => [i.key, i.cycleId]));
  expect(await cycleOf()).toEqual({
    "OPS-1": first!.id,
    "OPS-2": first!.id,
    "OPS-3": first!.id,
    "OPS-4": first!.id,
  });
  expect(backlog.family).toBe("backlog");
  app.clock.set("2027-01-12T09:00:00Z");
  await app.run(scheduleCycles, { teamId: team.id });
  expect(await cycleOf()).toEqual({
    "OPS-1": second!.id,
    "OPS-2": first!.id,
    "OPS-3": second!.id,
    "OPS-4": null,
  });
});

test("an issue goes into a cycle of its team that is not over", async () => {
  const { app, team } = await withIssues();
  await app.run(updateTeam, { teamId: team.id, settings: { cycles: { enabled: true } } });
  const [first] = (await app.run(scheduleCycles, { teamId: team.id })).created;
  app.clock.set("2027-01-12T09:00:00Z");
  await expect(app.run(updateIssue, { issue: "OPS-1", cycleId: first!.id })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
