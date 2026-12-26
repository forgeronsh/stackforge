import { table } from "@stackforge/sdk";

import { Comment } from "../../domain/entities/comment.entity.ts";

export const comments = table("comments", {
  description: "Comments and replies on issues.",
  row: Comment,
  people: { authorId: "mention" },
  indexes: [["issueId"]],
});
