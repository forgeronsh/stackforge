import type { Person } from "@stackforge/sdk";
import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { Comment, type CommentRow } from "../domain/entities/comment.entity.ts";
import { commentPolicy } from "./comment.policy.ts";

const who = (id: string, levels: string[] = ["read", "write"]): { person: Person } => ({
  person: testPerson(id, { levels }),
});
const comment = Comment.create({
  id: "cm_1",
  issueId: "is_1",
  authorId: "p_ada",
  body: "Looks like the printer again.",
  parentId: null,
  editedAt: null,
  deletedAt: null,
});
const rules = commentPolicy.rules as Record<
  string,
  (w: { person: Person }, c: CommentRow) => boolean
>;

test("the author edits and deletes; an admin deletes too", () => {
  expect(rules.edit!(who("p_ada"), comment)).toBe(true);
  expect(rules.edit!(who("p_bob", ["admin"]), comment)).toBe(false);
  expect(rules.delete!(who("p_bob", ["admin"]), comment)).toBe(true);
  expect(rules.delete!(who("p_bob"), comment)).toBe(false);
});
