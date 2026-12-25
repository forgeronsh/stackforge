import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { getIssue } from "../queries/get-issue.query.ts";
import { listIssues } from "../queries/list-issues.query.ts";
import { commentIssue } from "./comment-issue.action.ts";
import { createIssue } from "./create-issue.action.ts";

test("comments, replies in one thread, and the author and mentioned people follow", async () => {
  const { app } = await withIssues();
  const bob = app.as({ profile: "member", id: "p_bob" });
  const first = await bob.run(commentIssue, {
    issue: "OPS-1",
    body: "Same at gate 3, [Cy](person:p_cy) saw it.",
  });
  const reply = await app.run(commentIssue, { issue: "OPS-1", body: "Thanks", parentId: first.id });
  const nested = await bob.run(commentIssue, { issue: "OPS-1", body: "Sure", parentId: reply.id });
  expect([reply.parentId, nested.parentId]).toEqual([first.id, first.id]);
  expect((await app.run(getIssue, { issue: "OPS-1" })).issue.subscriberIds).toEqual([
    "p_ada",
    "p_bob",
    "p_cy",
  ]);
  expect(app.events.emitted("issue.commented")[0]).toMatchObject({
    key: "OPS-1",
    actorId: "p_bob",
    mentionIds: ["p_cy"],
    subscriberIds: ["p_ada", "p_bob", "p_cy"],
  });
});

test("a program files, comments and moves on with a name of its own, and follows nothing", async () => {
  const { app } = await withIssues();
  const robot = app.machine({ levels: ["read", "write"] });
  const { teamId } = (await robot.run(getIssue, { issue: "OPS-1" })).issue;
  const filed = await robot.run(createIssue, { teamId, title: "The nightly export failed" });
  expect(filed.creatorId).toMatch(/^mch_/);
  await robot.run(commentIssue, { issue: filed.key, body: "Failed again" });
  expect((await app.run(getIssue, { issue: filed.key })).issue.subscriberIds).toEqual([]);
  expect((await robot.run(listIssues, {})).map((issue) => issue.key)).toContain(filed.key);
});

test("a viewer does not comment", async () => {
  const { app } = await withIssues();
  await expect(
    app.as({ profile: "viewer", id: "p_cy" }).run(commentIssue, { issue: "OPS-1", body: "Hi" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("a comment tells the open lists and the issue's page to refresh, live", async () => {
  const { app } = await withIssues();
  const issue = (await app.run(getIssue, { issue: "OPS-1" })).issue;
  await app.run(commentIssue, { issue: "OPS-1", body: "On it" });
  expect(app.published).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ channel: "issues", key: null, event: "changed" }),
      expect.objectContaining({ channel: "issue", key: issue.id, event: "changed" }),
    ]),
  );
});
