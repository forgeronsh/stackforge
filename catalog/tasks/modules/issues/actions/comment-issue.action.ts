import { action, z } from "@stackforge/sdk";

import { Comment, CommentBody } from "../domain/entities/comment.entity.ts";
import { Issue } from "../domain/entities/issue.entity.ts";

export const commentIssue = action(
  {
    name: "issues.comment",
    description:
      "Comment on an issue in Markdown, or reply to a comment (parentId). Mention people as [Name](person:<id>): they hear of it. The author follows the issue from then on.",
    access: "write",
    input: z.object({ issue: z.string(), body: CommentBody, parentId: z.string().optional() }),
    output: Comment,
    emits: ["issue.commented"],
    cliArgs: ["issue", "body"],
  },
  async ({ issue: ref, body, parentId }, ctx) => {
    const { tracker, issues, comments, ids, caller, events } = ctx;
    const { issue } = await tracker.writable(ref);
    let threadId: string | null = null;
    if (parentId !== undefined) {
      const parent = await comments.get(parentId);
      threadId = parent.parentId ?? parent.id;
    }
    const comment = await comments.insert(
      Comment.create({
        id: ids.next("cm"),
        issueId: issue.id,
        authorId: caller.id,
        body,
        parentId: threadId,
        editedAt: null,
        deletedAt: null,
      }),
    );
    const mentionIds = Comment.mentions(comment, body);
    // A program has no inbox: it follows nothing.
    let followed = caller.kind === "machine" ? issue : Issue.subscribe(issue, caller.id);
    for (const id of mentionIds) followed = Issue.subscribe(followed, id);
    if (followed !== issue) await issues.update(followed);
    await tracker.changed(issue.id);
    events.emit("issue.commented", {
      issueId: issue.id,
      key: issue.key,
      title: issue.title,
      commentId: comment.id,
      actorId: caller.id,
      excerpt: body.length > 200 ? `${body.slice(0, 199)}…` : body,
      mentionIds,
      subscriberIds: followed.subscriberIds,
    });
    return comment;
  },
);
