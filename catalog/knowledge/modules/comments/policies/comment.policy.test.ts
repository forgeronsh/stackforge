import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import type { CommentRow } from "../domain/entities/comment.entity.ts";
import { commentPolicy } from "./comment.policy.ts";

test("only its author changes a comment", () => {
  const edit = commentPolicy.rules["edit"]!;
  const comment = { authorId: "p_ada" } as CommentRow;
  expect(edit({ person: testPerson("p_ada") }, comment)).toBe(true);
  expect(edit({ person: testPerson("p_bob", { levels: ["admin"] }) }, comment)).toBe(false);
});
