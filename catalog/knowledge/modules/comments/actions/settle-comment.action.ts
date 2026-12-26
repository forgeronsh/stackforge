import { action, z } from "@stackforge/sdk";

import type { pagesApi } from "../../pages/index.ts";
import { Comment } from "../domain/entities/comment.entity.ts";

export const settleComment = action(
  {
    name: "comments.settle",
    description: "Close a thread of comments: it is dealt with. `on` false opens it again.",
    access: "write",
    input: z.object({ comment: z.string(), on: z.boolean().default(true) }),
    output: Comment,
  },
  async ({ comment: id, on }, { comments, clock, person, modules }) => {
    const { pageId, threadId } = await comments.get(id);
    const after = await comments.patch(
      threadId ?? id,
      on ? { settledAt: clock.now(), settledBy: person.id } : { settledAt: null, settledBy: null },
    );
    await (modules.pages as ReturnType<(typeof pagesApi)["create"]>).changed(pageId);
    return after;
  },
);
