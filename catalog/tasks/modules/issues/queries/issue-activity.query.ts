import { query, z } from "@stackforge/sdk";

import { Comment, type CommentRow } from "../domain/entities/comment.entity.ts";
import { HistoryEntry, type HistoryEntryRow } from "../domain/entities/history-entry.entity.ts";

export const issueActivity = query(
  {
    name: "issues.activity",
    description:
      "What happened on an issue, oldest first: its history (created, status, assignee and other changes) and its comments with their replies.",
    access: "read",
    input: z.object({ issue: z.string() }),
    output: z.array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("history"), at: z.date(), entry: HistoryEntry }),
        z.object({
          type: z.literal("comment"),
          at: z.date(),
          comment: Comment,
          createdAt: z.date(),
        }),
      ]),
    ),
  },
  async ({ issue: ref }, { tracker, db, history }) => {
    const { issue } = await tracker.readable(ref);
    const entries: HistoryEntryRow[] = await history.list({ where: { issueId: issue.id } });
    const comments = (await db
      .selectFrom("comments")
      .selectAll()
      .where("issueId", "=", issue.id)
      .execute()) as (Record<string, unknown> & { createdAt: string })[];
    const items = [
      ...entries.map((entry) => ({ type: "history" as const, at: entry.at, entry })),
      ...comments.map((row) => {
        const { createdAt, updatedAt: _u, createdBy: _b, ...comment } = row;
        return {
          type: "comment" as const,
          at: new Date(createdAt),
          comment: comment as unknown as CommentRow,
          createdAt: new Date(createdAt),
        };
      }),
    ];
    return items.sort((a, b) => a.at.getTime() - b.at.getTime());
  },
);
