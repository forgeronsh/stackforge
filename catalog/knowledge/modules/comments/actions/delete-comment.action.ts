import { action, z } from "@stackforge/sdk";

import type { pagesApi } from "../../pages/index.ts";

export const deleteComment = action(
  {
    name: "comments.delete",
    description: "Delete a comment, with its answers when it starts a thread.",
    access: "write",
    input: z.object({ comment: z.string() }),
  },
  async ({ comment: id }, { comments, modules }) => {
    const { pageId } = await comments.get(id);
    await comments.delete(id);
    await (modules.pages as ReturnType<(typeof pagesApi)["create"]>).changed(pageId);
  },
);
