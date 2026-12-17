import { policy } from "@stackforge/sdk";

import type { CommentRow } from "../domain/entities/comment.entity.ts";

/** Only its author changes a comment; an admin also deletes one. */
export const commentPolicy = policy("comment", {
  edit: ({ person }, comment: CommentRow) => comment.authorId === person.id,
  delete: ({ person }, comment: CommentRow) =>
    comment.authorId === person.id || person.has("admin"),
});
