import { action, domainError, z } from "@stackforge/sdk";

import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";

/** Below this gap the team's order is spread out again. */
const MIN_GAP = 1e-6;

export const reorderIssue = action(
  {
    name: "issues.reorder",
    description:
      "Place an issue in the manual order of its team: right after one issue (after) or right before one (before), as when dragging it in a list.",
    access: "write",
    input: z
      .object({ issue: z.string(), after: z.string().optional(), before: z.string().optional() })
      .refine((i) => (i.after === undefined) !== (i.before === undefined), {
        message: "Give after or before, one of them.",
      }),
    output: Issue,
  },
  async ({ issue: ref, after, before }, { tracker, issues, db }) => {
    const { issue } = await tracker.writable(ref);
    const anchor: IssueRow = await tracker.find((after ?? before)!);
    if (anchor.teamId !== issue.teamId)
      throw domainError("CONFLICT", "Issues are ordered inside their team.");
    if (anchor.id === issue.id) return issue;
    await tracker.changed(issue.id);
    const neighbour = await db
      .selectFrom("issues")
      .select(["id", "sortOrder"])
      .where("teamId", "=", issue.teamId)
      .where("id", "!=", issue.id)
      .where("sortOrder", after ? ">" : "<", anchor.sortOrder)
      .orderBy("sortOrder", after ? "asc" : "desc")
      .limit(1)
      .executeTakeFirst();
    const edge = neighbour
      ? Number(neighbour.sortOrder)
      : anchor.sortOrder + (after ? 2048 : -2048);
    const sortOrder = (anchor.sortOrder + edge) / 2;
    if (Math.abs(edge - anchor.sortOrder) > MIN_GAP) {
      return issues.update(Issue.create({ ...issue, sortOrder }));
    }
    // Too close: spread the whole team again, 1024 apart, with the issue in its place.
    const order = (await db
      .selectFrom("issues")
      .select(["id"])
      .where("teamId", "=", issue.teamId)
      .where("id", "!=", issue.id)
      .orderBy("sortOrder")
      .orderBy("id")
      .execute()) as { id: string }[];
    const at = order.findIndex((r) => r.id === anchor.id) + (after ? 1 : 0);
    order.splice(at, 0, { id: issue.id });
    let mine = issue;
    for (const [i, { id }] of order.entries()) {
      const row: IssueRow = id === issue.id ? issue : await issues.get(id);
      const placed = await issues.update(Issue.create({ ...row, sortOrder: (i + 1) * 1024 }));
      if (id === issue.id) mine = placed;
    }
    return mine;
  },
);
