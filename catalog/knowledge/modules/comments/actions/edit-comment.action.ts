import { action, z } from "@stackforge/sdk";

import type { pagesApi } from "../../pages/index.ts";
import { Comment, CommentBody } from "../domain/entities/comment.entity.ts";

export const editComment = action(
  {
    name: "comments.edit",
    description: "Change what the person's own comment says.",
    access: "write",
    input: z.object({ comment: z.string(), body: CommentBody }),
    output: Comment,
  },
  async ({ comment: id, body }, { comments, authorize, clock, modules }) => {
    const before = await comments.get(id);
    authorize("comment.edit", before);
    const after = await comments.patch(id, { body, editedAt: clock.now() });
    await (modules.pages as ReturnType<(typeof pagesApi)["create"]>).changed(before.pageId);
    return after;
  },
);
