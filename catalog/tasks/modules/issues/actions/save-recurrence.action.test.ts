import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { fileRecurring } from "../triggers/file-recurring.trigger.ts";
import { listIssues } from "../queries/list-issues.query.ts";
import { listTemplates } from "../queries/list-templates.query.ts";
import { saveRecurrence } from "./save-recurrence.action.ts";

test("a weekly issue is filed at its hour, once, then waits for next week", async () => {
  const { app, team } = await withTeam();
  // 2027-01-01 is a Friday; 9 in Paris is 8 UTC.
  const weekly = (await app.run(saveRecurrence, {
    teamId: team.id,
    fields: { title: "Weekly safety walk", dueInDays: 1, subIssues: [{ title: "Gate 2" }] },
    every: { unit: "week", interval: 1 },
    startsOn: "2027-01-04",
  }))!;
  expect(weekly.nextAt).toEqual(new Date("2027-01-04T08:00:00Z"));
  const titles = async () =>
    (await app.run(listIssues, {})).map((i) => [i.title, i.dueDate, i.source?.kind]);
  app.clock.set("2027-01-04T08:00:00Z");
  await app.runJob(fileRecurring);
  await app.runJob(fileRecurring, { runId: "twice" });
  expect(await titles()).toEqual([
    ["Weekly safety walk", "2027-01-05", "recurring"],
    ["Gate 2", null, "recurring"],
  ]);
  const [saved] = (await app.run(listTemplates, { teamId: team.id })).recurring;
  expect(saved).toMatchObject({ filed: 1, nextAt: new Date("2027-01-11T08:00:00Z") });

  await app.run(saveRecurrence, { recurrenceId: weekly.id, paused: true });
  app.clock.set("2027-01-25T10:00:00Z");
  await app.runJob(fileRecurring, { runId: "paused" });
  expect(await titles()).toHaveLength(2);
  const back = await app.run(saveRecurrence, { recurrenceId: weekly.id, paused: false });
  expect(back?.nextAt).toEqual(new Date("2027-02-01T08:00:00Z"));
  expect(await app.run(saveRecurrence, { recurrenceId: weekly.id, delete: true })).toBeNull();
  expect((await app.run(listTemplates, { teamId: team.id })).recurring).toEqual([]);
});
