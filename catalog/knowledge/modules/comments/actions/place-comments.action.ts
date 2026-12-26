import { action, z } from "@stackforge/sdk";

import { Anchor } from "../domain/entities/comment.entity.ts";

export const placeComments = action(
  {
    name: "comments.place",
    description:
      "Say where the words of some comments now stand, after the text of their page was saved. The editor does it.",
    access: "write",
    input: z.object({
      page: z.string(),
      places: z.array(z.object({ comment: z.string(), anchor: Anchor.nullable() })).max(500),
    }),
  },
  async ({ page, places }, { comments }) => {
    for (const { comment, anchor } of places)
      await comments.updateMany({
        where: { id: comment, pageId: page, threadId: null },
        set: { anchor },
      });
  },
);
