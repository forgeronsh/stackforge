import { action, z } from "@stackforge/sdk";

import { Issue } from "../domain/entities/issue.entity.ts";

export const trashIssue = action(
  {
    name: "issues.trash",
    description:
      "Delete an issue: it goes to the trash, where it can be restored (restore: true) for 30 days.",
    access: "delete",
    input: z.object({ issue: z.string(), restore: z.boolean().default(false) }),
    output: Issue,
  },
  async ({ issue: ref, restore }, { tracker, issues, clock, audit }) => {
    const { issue } = await tracker.writable(ref);
    const next = restore ? Issue.untrash(issue) : Issue.trash(issue, clock.now());
    if (next.trashedAt === issue.trashedAt) return issue;
    await tracker.record(issue.id, restore ? "restored" : "trashed");
    audit.record(restore ? "issue.restored" : "issue.trashed", {
      issueId: issue.id,
      key: issue.key,
    });
    return issues.update(next);
  },
);
