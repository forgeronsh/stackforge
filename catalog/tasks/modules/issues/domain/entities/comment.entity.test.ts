import { expect, test } from "vitest";

import { Comment } from "./comment.entity.ts";

const now = new Date("2027-01-04T09:00:00Z");
const comment = Comment.create({
  id: "cm_1",
  issueId: "is_1",
  authorId: "p_ada",
  body: "Ask [Bob](person:p_bob) and [Cy](person:p_cy), then [Bob](person:p_bob) again.",
  parentId: null,
  editedAt: null,
  deletedAt: null,
});

test("mentions are the people linked in the text, once each", () => {
  expect(Comment.mentions(comment, comment.body)).toEqual(["p_bob", "p_cy"]);
});

test("edited, then deleted, a comment keeps its place", () => {
  const edited = Comment.edit(comment, "Fixed.", now);
  expect(edited).toMatchObject({ body: "Fixed.", editedAt: now });
  const deleted = Comment.remove(edited, now);
  expect(deleted).toMatchObject({ body: "(deleted)", deletedAt: now });
  expect(() => Comment.edit(deleted, "Back", now)).toThrow(/deleted/);
});
