import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { subscribeIssue } from "./subscribe-issue.action.ts";

test("a viewer follows an issue and stops", async () => {
  const { app } = await withIssues();
  const cy = app.as({ profile: "viewer", id: "p_cy" });
  expect((await cy.run(subscribeIssue, { issue: "OPS-1" })).subscriberIds).toEqual([
    "p_ada",
    "p_cy",
  ]);
  expect(
    (await cy.run(subscribeIssue, { issue: "OPS-1", subscribed: false })).subscriberIds,
  ).toEqual(["p_ada"]);
});
