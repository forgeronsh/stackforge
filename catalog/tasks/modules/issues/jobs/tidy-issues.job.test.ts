import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { bulkUpdateIssues } from "../actions/bulk-update-issues.action.ts";
import { commentIssue } from "../actions/comment-issue.action.ts";
import { createIssue } from "../actions/create-issue.action.ts";
import { relateIssues } from "../actions/relate-issues.action.ts";
import { trashIssue } from "../actions/trash-issue.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { comments } from "../data/tables/comments.table.ts";
import { identifiers } from "../data/tables/identifiers.table.ts";
import { issues } from "../data/tables/issues.table.ts";
import { relations } from "../data/tables/relations.table.ts";
import { tidyIssues } from "./tidy-issues.job.ts";

const DAY = 86_400_000;

test("closes stale issues, archives old closed ones, empties the trash after 30 days", async () => {
  const { app, team } = await withIssues();
  await app.run(updateTeam, {
    teamId: team.id,
    settings: { autoCloseMonths: 3, autoArchiveMonths: 1 },
  });
  await app.run(bulkUpdateIssues, { issues: ["OPS-2"], family: "completed" });
  await app.run(relateIssues, { issue: "OPS-3", kind: "blocks", other: "OPS-1" });
  await app.run(commentIssue, { issue: "OPS-3", body: "Gate code changed." });
  await app.run(trashIssue, { issue: "OPS-3" });

  app.clock.advance(40 * DAY);
  await app.run(updateIssue, { issue: "OPS-1", title: "Printer jams again" });
  await app.runJob(tidyIssues);
  const byKey = async () =>
    Object.fromEntries(
      (await app.rows(issues)).map((i) => [i.key, [i.family, i.archivedAt !== null]]),
    );
  expect(await byKey()).toEqual({ "OPS-1": ["backlog", false], "OPS-2": ["completed", true] });
  expect(await app.rows(comments)).toEqual([]);
  expect(await app.rows(relations)).toEqual([]);
  expect((await app.rows(identifiers)).map((k) => k.id)).toContain("OPS-3");
  expect((await app.run(createIssue, { teamId: team.id, title: "New" })).key).toBe("OPS-4");

  app.clock.advance(95 * DAY);
  await app.runJob(tidyIssues, { runId: "later" });
  expect((await byKey())["OPS-1"]).toEqual(["canceled", false]);
});
