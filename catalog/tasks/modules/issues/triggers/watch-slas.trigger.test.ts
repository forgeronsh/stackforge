import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { bulkUpdateIssues } from "../actions/bulk-update-issues.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { getIssue } from "../queries/get-issue.query.ts";
import { watchSlas } from "./watch-slas.trigger.ts";

test("urgent issues get 24 hours; the assignee hears once, an hour before", async () => {
  const { app, team } = await withIssues();
  const bob = app.as({ profile: "member", id: "p_bob" });
  await app.run(updateTeam, { teamId: team.id, settings: { sla: { enabled: true } } });
  await app.run(updateIssue, { issue: "OPS-1", priority: 1, assigneeId: "p_bob" });
  await app.run(updateIssue, { issue: "OPS-2", priority: 2, dueDate: "2027-01-20" });
  await app.run(updateIssue, { issue: "OPS-3", priority: 3 });
  const sla = async (key: string) => (await app.run(getIssue, { issue: key })).issue.sla;
  expect(await sla("OPS-1")).toMatchObject({
    breachesAt: new Date("2027-01-02T09:00:00Z"),
    kind: "hours",
    outcome: null,
  });
  expect(await sla("OPS-2")).toBeNull();
  expect(await sla("OPS-3")).toBeNull();

  // High keeps the clock started when it was urgent: a week from then.
  await app.run(updateIssue, { issue: "OPS-1", priority: 2 });
  expect((await sla("OPS-1"))?.breachesAt).toEqual(new Date("2027-01-08T09:00:00Z"));
  await app.run(updateIssue, { issue: "OPS-1", priority: 1 });

  app.clock.set("2027-01-02T07:00:00Z");
  await app.runJob(watchSlas);
  const warned = async () =>
    (await bob.run(listInbox, {})).items.filter((n) => n.kind === "slaAtRisk").map((n) => n.text);
  expect(await warned()).toEqual([]);
  app.clock.set("2027-01-02T08:15:00Z");
  await app.runJob(watchSlas, { runId: "later" });
  await app.runJob(watchSlas, { runId: "again" });
  expect(await warned()).toEqual(["SLA breaches at 09:00 UTC on OPS-1: Printer jams"]);

  app.clock.set("2027-01-02T10:00:00Z");
  await app.run(bulkUpdateIssues, { issues: ["OPS-1"], family: "completed" });
  expect((await sla("OPS-1"))?.outcome).toBe("failed");
});
