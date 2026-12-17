import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { commentIssue } from "./comment-issue.action.ts";
import { editComment } from "./edit-comment.action.ts";

test("the author edits; an admin deletes; others do neither", async () => {
  const { app } = await withIssues();
  const bob = app.as({ profile: "member", id: "p_bob" });
  const cy = app.as({ profile: "member", id: "p_cy" });
  const comment = await bob.run(commentIssue, { issue: "OPS-1", body: "Typo" });
  expect((await bob.run(editComment, { commentId: comment.id, body: "Fixed" })).body).toBe("Fixed");
  await expect(cy.run(editComment, { commentId: comment.id, body: "No" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(app.run(editComment, { commentId: comment.id, body: "No" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const deleted = await app.run(editComment, { commentId: comment.id, delete: true });
  expect(deleted).toMatchObject({ body: "(deleted)", deletedAt: app.clock.now() });
  await expect(app.run(editComment, { commentId: comment.id })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});
