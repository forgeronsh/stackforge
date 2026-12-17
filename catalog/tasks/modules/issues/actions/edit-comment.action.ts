import { action, z } from "@stackforge/sdk";

import { Comment, CommentBody } from "../domain/entities/comment.entity.ts";

export const editComment = action(
  {
    name: "issues.editComment",
    description:
      "Change the text of one's own comment, or delete it (delete: true; an admin may delete anyone's). A deleted comment keeps its place in the thread.",
    access: "write",
    input: z
      .object({
        commentId: z.string(),
        body: CommentBody.optional(),
        delete: z.boolean().default(false),
      })
      .refine((i) => i.delete || i.body !== undefined, {
        message: "Give a body, or delete: true.",
      }),
    output: Comment,
  },
  async ({ commentId, body, delete: remove }, { tracker, comments, authorize, clock }) => {
    const comment = await comments.get(commentId);
    await tracker.readable(comment.issueId);
    if (remove) {
      authorize("comment.delete", comment);
      return comments.update(Comment.remove(comment, clock.now()));
    }
    authorize("comment.edit", comment);
    return comments.update(Comment.edit(comment, body!, clock.now()));
  },
);
