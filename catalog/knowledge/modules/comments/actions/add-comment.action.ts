import { action, domainError, z } from "@stackforge/sdk";

import type { pagesApi } from "../../pages/index.ts";
import { Anchor, Comment, CommentBody } from "../domain/entities/comment.entity.ts";

export const addComment = action(
  {
    name: "comments.add",
    description:
      "Comment a page, some words of it (`quote`), or answer a comment (`thread`). [Name](person:<id>) names someone, who hears of it.",
    access: "write",
    input: z.object({
      page: z.string(),
      body: CommentBody,
      thread: z.string().nullable().default(null),
      quote: z.string().max(500).nullable().default(null),
      letters: Anchor.nullable().default(null),
    }),
    output: Comment,
    emits: ["comment.told"],
    cliArgs: ["page", "body"],
  },
  async ({ page: pageId, body, thread, quote, letters }, ctx) => {
    const { comments, ids, clock, person, events } = ctx;
    const pages = ctx.modules.pages as ReturnType<(typeof pagesApi)["create"]>;
    const page = await pages.page(pageId);
    if (!(await pages.comments(pageId)))
      throw domainError("FORBIDDEN", "You can read this page, not comment it.");
    const first = thread === null ? null : await comments.get(thread);
    if (first && first.pageId !== pageId)
      throw domainError("INVALID_INPUT", "This comment is on another page.");
    const threadId = first === null ? null : (first.threadId ?? first.id);
    // An answer opens a settled thread again.
    if (threadId !== null) await comments.patch(threadId, { settledAt: null, settledBy: null });
    const comment = await comments.insert(
      Comment.create({
        id: ids.next("cm"),
        pageId,
        threadId,
        authorId: person.id,
        body,
        quote: threadId === null ? quote : null,
        letters: threadId === null ? letters : null,
        at: clock.now(),
        editedAt: null,
        settledAt: null,
        settledBy: null,
      }),
    );
    const others =
      threadId === null
        ? []
        : await comments.list({ where: { OR: [{ id: threadId }, { threadId }] }, limit: 500 });
    events.emit("comment.told", {
      pageId,
      commentId: threadId ?? comment.id,
      actorId: person.id,
      text: Comment.plain(comment, body).slice(0, 300),
      namedIds: Comment.people(comment, body),
      threadIds: [...new Set(others.map((c) => c.authorId))],
      ownerId: page.ownerId,
    });
    await pages.changed(pageId);
    return comment;
  },
);
