import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { listIssues } from "../queries/list-issues.query.ts";
import { reorderIssue } from "./reorder-issue.action.ts";

const keys = async (app: Awaited<ReturnType<typeof withIssues>>["app"]) =>
  (await app.run(listIssues, {})).map((i) => i.key);

test("places an issue after or before another, as a drag does", async () => {
  const { app } = await withIssues();
  await app.run(reorderIssue, { issue: "OPS-3", after: "OPS-1" });
  expect(await keys(app)).toEqual(["OPS-1", "OPS-3", "OPS-2"]);
  await app.run(reorderIssue, { issue: "OPS-2", before: "OPS-1" });
  expect(await keys(app)).toEqual(["OPS-2", "OPS-1", "OPS-3"]);
  await app.run(reorderIssue, { issue: "OPS-2", after: "OPS-3" });
  expect(await keys(app)).toEqual(["OPS-1", "OPS-3", "OPS-2"]);
});

test("spreads the order again when two issues get too close", async () => {
  const { app } = await withIssues();
  for (let i = 0; i < 40; i += 1) {
    await app.run(reorderIssue, {
      issue: i % 2 ? "OPS-3" : "OPS-2",
      before: i % 2 ? "OPS-2" : "OPS-3",
    });
  }
  expect(await keys(app)).toEqual(["OPS-1", "OPS-3", "OPS-2"]);
  const orders = (await app.run(listIssues, {})).map((i) => i.sortOrder);
  expect(orders[1]! - orders[0]!).toBeGreaterThan(1e-6);
});

test("issues are ordered inside their team, after or before, not both", async () => {
  const { app } = await withIssues();
  await expect(
    app.run(reorderIssue, { issue: "OPS-1", after: "OPS-2", before: "OPS-3" }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});
