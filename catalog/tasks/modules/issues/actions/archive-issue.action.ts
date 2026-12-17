import { action, z } from "@stackforge/sdk";

import { Issue } from "../domain/entities/issue.entity.ts";

export const archiveIssue = action(
  {
    name: "issues.archive",
    description:
      "Archive an issue: it leaves lists and views but stays searchable and readable. unarchive: true brings it back.",
    access: "write",
    input: z.object({ issue: z.string(), unarchive: z.boolean().default(false) }),
    output: Issue,
    emits: ["issue.updated"],
  },
  async ({ issue: ref, unarchive }, { tracker, issues, clock }) => {
    const { issue } = await tracker.writable(ref);
    const next = unarchive ? Issue.unarchive(issue) : Issue.archive(issue, clock.now());
    if (next === issue || next.archivedAt === issue.archivedAt) return issue;
    await tracker.record(issue.id, unarchive ? "unarchived" : "archived");
    return issues.update(next);
  },
);
