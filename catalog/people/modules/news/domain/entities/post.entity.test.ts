import { expect, test } from "vitest";

import { Post } from "./post.entity.ts";

test("news have a title and a text", () => {
  const post = { id: "po_1", title: "Closing", authorId: "nadia", at: new Date() };
  expect(Post.create({ ...post, text: "At 2 p.m." }).text).toBe("At 2 p.m.");
  expect(() => Post.create({ ...post, text: " " })).toThrow(/text/);
});
