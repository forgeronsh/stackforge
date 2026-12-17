import { action, domainError, z } from "@stackforge/sdk";

import { Issue, IssueFields } from "../domain/entities/issue.entity.ts";

export const updateIssue = action(
  {
    name: "issues.update",
    description:
      "Change an issue, by id or key (OPS-142): title, description, status, priority (1 urgent to 4 low, 0 none), assignee, labels, estimate, due date, parent, links. Only the fields given change; null clears one.",
    access: "write",
    input: IssueFields.omit({ projectId: true, milestoneId: true, cycleId: true })
      .partial()
      .extend({ issue: z.string(), statusId: z.string().optional() }),
    output: Issue,
    emits: ["issue.updated"],
    cliArgs: ["issue"],
  },
  async ({ issue: ref, statusId, ...changes }, { tracker, clock }) => {
    const { issue, team } = await tracker.writable(ref);
    if (changes.labelIds !== undefined)
      await tracker.checkLabels(team, changes.labelIds, issue.labelIds);
    if (changes.estimate !== undefined) tracker.checkEstimate(team, changes.estimate);
    if (changes.parentId !== undefined)
      changes.parentId = await tracker.checkParent(issue.id, changes.parentId);
    let next = Issue.edit(issue, changes);
    if (statusId !== undefined) {
      const status = await tracker.statusOf(team, statusId);
      if (status.family === "duplicate")
        throw domainError("CONFLICT", "Mark an issue as a duplicate with issues.markDuplicate.");
      next = Issue.setStatus(next, status, clock.now());
    }
    return tracker.save(issue, next);
  },
);
