import { query, z } from "@stackforge/sdk";

import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";

const OPEN = ["unstarted", "started"] as const;

/** Due first (oldest date first, none last), then by priority (urgent first, none last). */
const byDue = (a: IssueRow, b: IssueRow) =>
  (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
  (a.priority || 5) - (b.priority || 5) ||
  a.sortOrder - b.sortOrder;

export const today = query(
  {
    name: "issues.today",
    description:
      "The person's day: their open issues (todo and started) by due date then priority, each with the open issues that block it, and the open issues they wait on: the ones they created or that block their own, now with someone else.",
    access: "read",
    input: z.object({ limit: z.int().min(1).max(200).default(100) }),
    output: z.object({
      mine: z.array(Issue.extend({ blockedBy: z.array(z.string()) })),
      waiting: z.array(Issue),
    }),
  },
  async ({ limit }, { db, tracker, person }) => {
    const teams = (await tracker.readableTeamIds()) as string[];
    if (teams.length === 0) return { mine: [], waiting: [] };
    const open = () =>
      db
        .selectFrom("issues")
        .selectAll()
        .where("teamId", "in", teams)
        .where("family", "in", OPEN)
        .where("archivedAt", "is", null)
        .where("trashedAt", "is", null);
    const mine = (await open().where("assigneeId", "=", person.id).execute()) as IssueRow[];
    const ids = mine.map((i) => i.id);
    const blocks: { fromId: string; toId: string }[] = ids.length
      ? await db
          .selectFrom("relations")
          .select(["fromId", "toId"])
          .where("kind", "=", "blocks")
          .where("toId", "in", ids)
          .execute()
      : [];
    const blockers = (
      blocks.length
        ? await open()
            .where(
              "id",
              "in",
              blocks.map((b) => b.fromId),
            )
            .execute()
        : []
    ) as IssueRow[];
    const openBlocker = new Map(blockers.map((b) => [b.id, b]));
    const created = (await open()
      .where("creatorId", "=", person.id)
      .where("assigneeId", "is not", null)
      .where("assigneeId", "!=", person.id)
      .execute()) as IssueRow[];
    const waiting = new Map<string, IssueRow>();
    for (const issue of [...created, ...blockers])
      if (issue.assigneeId !== person.id) waiting.set(issue.id, issue);
    return {
      mine: mine
        .sort(byDue)
        .slice(0, limit)
        .map((issue) => ({
          ...issue,
          blockedBy: blocks
            .filter((b) => b.toId === issue.id && openBlocker.has(b.fromId))
            .map((b) => openBlocker.get(b.fromId)!.key),
        })),
      waiting: [...waiting.values()].sort(byDue).slice(0, limit),
    };
  },
);
