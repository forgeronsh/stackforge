import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { listIssues } from "../queries/list-issues.query.ts";
import { trashIssue } from "./trash-issue.action.ts";
import { updateIssue } from "./update-issue.action.ts";

test("a trashed issue is out of the lists, frozen, and restorable", async () => {
  const { app } = await withIssues();
  await app.run(trashIssue, { issue: "OPS-1" });
  expect((await app.run(listIssues, {})).map((i) => i.key)).toEqual(["OPS-2", "OPS-3"]);
  expect((await app.run(listIssues, { trashed: true })).map((i) => i.key)).toEqual(["OPS-1"]);
  await expect(app.run(updateIssue, { issue: "OPS-1", title: "X" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await app.run(trashIssue, { issue: "OPS-1", restore: true });
  expect(app.records.map((r) => r.event)).toEqual(["issue.trashed", "issue.restored"]);
});

test("deleting needs the delete level", async () => {
  const { app } = await withIssues();
  await expect(
    app.as({ profile: "viewer", id: "p_cy" }).run(trashIssue, { issue: "OPS-1" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
