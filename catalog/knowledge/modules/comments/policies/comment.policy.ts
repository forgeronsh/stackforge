import { policy } from "@stackforge/sdk";

import type { CommentRow } from "../domain/entities/comment.entity.ts";

/** Only its author changes what a comment says. */
export const commentPolicy = policy("comment", {
  edit: ({ person }, comment: CommentRow) => comment.authorId === person.id,
});
