import { expect, test } from "vitest";

import { Like } from "./like.entity.ts";

test("a like is of a post, by an account", () => {
  expect(Like.create({ id: "po_1:tom", postId: "po_1", memberId: "tom" }).memberId).toBe("tom");
});
