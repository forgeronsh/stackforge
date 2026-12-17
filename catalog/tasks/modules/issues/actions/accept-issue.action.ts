import { action, domainError, z } from "@stackforge/sdk";

import { Issue, IssueFields } from "../domain/entities/issue.entity.ts";

export const acceptIssue = action(
  {
    name: "issues.accept",
    description:
      "Accept an issue out of triage into the team's workflow: the team's default status, or the status given, with an assignee and a priority if wanted.",
    access: "write",
    input: z.object({
      issue: z.string(),
      statusId: z.string().optional(),
      assigneeId: IssueFields.shape.assigneeId.optional(),
      priority: IssueFields.shape.priority.optional(),
    }),
    output: Issue,
    emits: ["issue.updated"],
  },
  async ({ issue: ref, statusId, ...changes }, { tracker, clock }) => {
    const { issue, team } = await tracker.writable(ref);
    if (issue.family !== "triage") throw domainError("CONFLICT", `${issue.key} is not in triage.`);
    const status = await tracker.statusOf(team, statusId ?? team.defaultStatusId);
    if (status.family === "triage" || status.family === "duplicate")
      throw domainError("CONFLICT", "An accepted issue leaves triage for the workflow.");
    return tracker.save(issue, Issue.setStatus(Issue.edit(issue, changes), status, clock.now()));
  },
);
