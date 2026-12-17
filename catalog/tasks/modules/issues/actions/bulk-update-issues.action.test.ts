import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { issues } from "../data/tables/issues.table.ts";
import { addLabel } from "../../teams/actions/add-label.action.ts";
import { bulkUpdateIssues } from "./bulk-update-issues.action.ts";

test("changes a selection at once: family, priority, labels", async () => {
  const { app, team } = await withIssues();
  const bug = await app.run(addLabel, { teamId: team.id, name: "Bug" });
  const changed = await app.run(bulkUpdateIssues, {
    issues: ["OPS-1", "OPS-2", "OPS-1"],
    family: "started",
    priority: 2,
    addLabelIds: [bug.id],
  });
  expect(changed.map((i) => [i.key, i.family, i.priority, i.labelIds])).toEqual([
    ["OPS-1", "started", 2, [bug.id]],
    ["OPS-2", "started", 2, [bug.id]],
  ]);
  const removed = await app.run(bulkUpdateIssues, { issues: ["OPS-1"], removeLabelIds: [bug.id] });
  expect(removed[0]!.labelIds).toEqual([]);
});

test("all or nothing: one unknown issue stops the whole change", async () => {
  const { app } = await withIssues();
  await expect(
    app.run(bulkUpdateIssues, { issues: ["OPS-1", "OPS-99"], priority: 1 }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await app.rows(issues)).map((i) => i.priority)).toEqual([0, 0, 0]);
});
