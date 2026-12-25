import { policy } from "@stackforge/sdk";

import type { CommentRow } from "../domain/entities/comment.entity.ts";

/** Only its author changes a comment; an admin also deletes one. */
export const commentPolicy = policy("comment", {
  edit: ({ caller }, comment: CommentRow) => comment.authorId === caller.id,
  delete: ({ caller }, comment: CommentRow) =>
    comment.authorId === caller.id || caller.has("admin"),
});
