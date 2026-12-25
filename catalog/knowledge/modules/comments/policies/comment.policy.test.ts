import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import type { CommentRow } from "../domain/entities/comment.entity.ts";
import { commentPolicy } from "./comment.policy.ts";

const as = (...who: Parameters<typeof testPerson>) => {
  const person = testPerson(...who);
  return { person, caller: person };
};

test("only its author changes a comment", () => {
  const edit = commentPolicy.rules["edit"]!;
  const comment = { authorId: "p_ada" } as CommentRow;
  expect(edit(as("p_ada"), comment)).toBe(true);
  expect(edit(as("p_bob", { levels: ["admin"] }), comment)).toBe(false);
});
