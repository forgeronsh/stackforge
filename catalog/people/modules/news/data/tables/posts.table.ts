import { many, table } from "@stackforge/sdk";

import { Post } from "../../domain/entities/post.entity.ts";

export const posts = table(
  "posts",
  {
    description: "What the company tells everyone.",
    row: Post,
    people: { authorId: "mention" },
    indexes: [["at"]],
    relations: { likes: many("likes", { by: "postId" }) },
  },
  { read: () => true, write: ({ person }) => person.has("hr") },
);
