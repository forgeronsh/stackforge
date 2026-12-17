import { action, domainError, z } from "@stackforge/sdk";

import { Issue, IssueFields, type IssueRow } from "../domain/entities/issue.entity.ts";

export const bulkUpdateIssues = action(
  {
    name: "issues.bulkUpdate",
    description:
      "Change up to 100 issues at once, as the selection bar does: status (by family, the first status of that family in each issue's team), priority, assignee, labels to add or remove, due date, project, cycle. All change or none.",
    access: "write",
    input: z.object({
      issues: z.array(z.string()).min(1).max(100),
      family: z.enum(["backlog", "unstarted", "started", "completed", "canceled"]).optional(),
      priority: IssueFields.shape.priority.optional(),
      assigneeId: IssueFields.shape.assigneeId.optional(),
      addLabelIds: z.array(z.string()).max(10).default([]),
      removeLabelIds: z.array(z.string()).max(10).default([]),
      dueDate: IssueFields.shape.dueDate.optional(),
      projectId: IssueFields.shape.projectId.optional(),
      cycleId: IssueFields.shape.cycleId.optional(),
    }),
    output: z.array(Issue),
    emits: ["issue.updated"],
  },
  async (input, { tracker, clock }) => {
    const { issues: refs, family, addLabelIds, removeLabelIds, ...changes } = input;
    const unique = [...new Set(refs)];
    const saved: IssueRow[] = [];
    for (const ref of unique) {
      const { issue, team } = await tracker.writable(ref);
      const labelIds = [
        ...issue.labelIds.filter((id: string) => !removeLabelIds.includes(id)),
        ...addLabelIds,
      ];
      if (addLabelIds.length > 0) await tracker.checkLabels(team, labelIds, issue.labelIds);
      await tracker.checkPlan(team, changes, issue);
      const leaves = changes.projectId !== undefined && changes.projectId !== issue.projectId;
      let next = Issue.edit(issue, {
        ...changes,
        labelIds,
        ...(leaves ? { milestoneId: null } : {}),
      });
      if (family !== undefined)
        next = await tracker.autoCycle(
          team,
          Issue.setStatus(next, await tracker.firstOf(team, family), clock.now()),
        );
      saved.push(await tracker.save(issue, next));
    }
    if (saved.length === 0) throw domainError("NOT_FOUND", "No issue to change.");
    return saved;
  },
);
