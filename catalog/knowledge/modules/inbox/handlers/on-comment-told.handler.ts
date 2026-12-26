import { handler } from "@stackforge/sdk";

import type { Deliver } from "../services/deliver.service.ts";

/** A comment: those it names first, then the thread it answers, then the owner of the page. */
export const onCommentTold = handler(
  { name: "inbox-on-comment-told", event: "comment.told", mode: "queue" },
  async (payload, ctx) => {
    const told = payload as {
      pageId: string;
      commentId: string;
      actorId: string;
      text: string;
      namedIds: string[];
      threadIds: string[];
      ownerId: string;
    };
    await (ctx.deliver as Deliver)(told, [
      ...told.namedIds.map((id) => [id, "mention"] as const),
      ...told.threadIds.map((id) => [id, "reply"] as const),
      [told.ownerId, "comment"],
    ]);
  },
);
