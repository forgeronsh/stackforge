import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { listIssues } from "../queries/list-issues.query.ts";
import { archiveIssue } from "./archive-issue.action.ts";

test("an archived issue leaves the lists until unarchived", async () => {
  const { app } = await withIssues();
  await app.run(archiveIssue, { issue: "OPS-2" });
  expect((await app.run(listIssues, {})).map((i) => i.key)).toEqual(["OPS-1", "OPS-3"]);
  expect((await app.run(listIssues, { archived: true })).map((i) => i.key)).toEqual(["OPS-2"]);
  await app.run(archiveIssue, { issue: "OPS-2", unarchive: true });
  expect(await app.run(listIssues, { archived: true })).toEqual([]);
});
