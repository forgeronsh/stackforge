import { one, table } from "@stackforge/sdk";

import { Like } from "../../domain/entities/like.entity.ts";

export const likes = table(
  "likes",
  {
    description: "Who liked which post.",
    row: Like,
    people: { memberId: "about" },
    indexes: [["postId"]],
    relations: { post: one("posts", { by: "postId", onDelete: "cascade" }) },
  },
  { read: () => true, write: ({ person }) => ({ memberId: person.id }) },
);
