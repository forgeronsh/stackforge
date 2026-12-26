import { query, z } from "@stackforge/sdk";

import type { pagesApi } from "../../pages/index.ts";
import { Comment } from "../domain/entities/comment.entity.ts";

export const listComments = query(
  {
    name: "comments.list",
    description:
      "The comments of a page, thread by thread, the oldest first, settled ones included.",
    access: "read",
    input: z.object({ page: z.string() }),
    output: z.array(Comment.extend({ answers: z.array(Comment) })),
  },
  async ({ page }, { comments, modules }) => {
    await (modules.pages as ReturnType<(typeof pagesApi)["create"]>).page(page);
    const all = await comments.list({
      where: { pageId: page },
      orderBy: { at: "asc" },
      limit: 2000,
    });
    return all
      .filter((c) => c.threadId === null)
      .map((c) => ({ ...c, answers: all.filter((a) => a.threadId === c.id) }));
  },
);
