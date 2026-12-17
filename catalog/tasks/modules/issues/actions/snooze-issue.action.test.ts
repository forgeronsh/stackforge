import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { triageQueue } from "../queries/triage-queue.query.ts";
import { createIssue } from "./create-issue.action.ts";
import { snoozeIssue } from "./snooze-issue.action.ts";

test("a snoozed issue leaves the triage queue and comes back on time", async () => {
  const { app, team } = await withTeam();
  await app.run(createIssue, { teamId: team.id, title: "A", triage: true });
  await app.run(createIssue, { teamId: team.id, title: "B", triage: true });
  await app.run(snoozeIssue, { issue: "OPS-1", until: new Date("2027-01-02T09:00:00Z") });
  const keys = async (snoozed = false) =>
    (await app.run(triageQueue, { teamId: team.id, snoozed })).map((i) => i.key);
  expect(await keys()).toEqual(["OPS-2"]);
  expect(await keys(true)).toEqual(["OPS-1"]);
  app.clock.set("2027-01-02T09:00:00Z");
  expect(await keys()).toEqual(["OPS-1", "OPS-2"]);
  await expect(
    app.run(snoozeIssue, { issue: "OPS-2", until: new Date("2026-12-31T00:00:00Z") }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});
