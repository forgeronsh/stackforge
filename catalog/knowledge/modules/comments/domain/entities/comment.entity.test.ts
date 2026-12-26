import { expect, test } from "vitest";

import { Comment, type CommentRow } from "./comment.entity.ts";

test("a comment gives the people it names, and its words without their ids", () => {
  const body = "Ask [Cy](person:p_cy), then [Cy](person:p_cy) or [Bo](person:p_bo).";
  const comment = { body } as CommentRow;
  expect(Comment.people(comment, body)).toEqual(["p_cy", "p_bo"]);
  expect(Comment.plain(comment, body)).toBe("Ask @Cy, then @Cy or @Bo.");
});
